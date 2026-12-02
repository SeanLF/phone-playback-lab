// Spike: a Service Worker that turns a media file as it was downloaded (MKV/MP4) into HLS for Safari's native player.
// The server only serves the file's bytes. Everything here reuses playsvideo's pipeline.
//   GET /sws/v/<segSec>/<file>/index.m3u8  playlist from the keyframe index
//   GET /sws/v/<segSec>/<file>/init.mp4    fMP4 init segment
//   GET /sws/v/<segSec>/<file>/seg-N.m4s   fMP4 media segment N, remuxed from exact byte ranges
// <segSec> is the target segment length, so variants can be compared side by side.
// Query on the playlist URL, per session: ?ahead=N build N segments ahead; ?exact=1 fetch and read only the clusters a
// segment lives in (collect.ts); ?stream=1 answer segments with a streamed body, one fragment per keyframe (build.ts);
// ?tail=exact a read near the file's end (the index) fetches from the missing byte on, not the last 4 MiB; ?r=<test>
// rides on the session's byte-range requests, so the Mac's request log (server/files.ts) can tell tests apart.
// Every byte-range request to the Mac is logged (tap.ts) with the segment it was for.

import type { ClusterIndex } from '@psv/pipeline/cluster-index.js';
import { clusterByteRange, readClusterIndex } from '@psv/pipeline/cluster-index.js';
import type { DemuxResult } from '@psv/pipeline/demux.js';
import { demuxUrlRanged, getKeyframeIndex } from '@psv/pipeline/demux.js';
import { buildMkvKeyframeIndexFromSource } from '@psv/pipeline/mkv-keyframe-index.js';
import { generateVodPlaylist } from '@psv/pipeline/playlist.js';
import type { RangeSource } from '@psv/pipeline/range-source.js';
import { buildSegmentPlan } from '@psv/pipeline/segment-plan.js';
import { MAX_AUDIO_PREROLL_SEC, MAX_SEGMENT_KEYFRAME_REWIND_SEC } from '@psv/pipeline/segment-processor.js';
import type { PlannedSegment } from '@psv/pipeline/types.js';
import { type BuildCtx, buildSegment, buildStock } from './build.ts';
import { cueAt, videoCuePositions } from './collect.ts';
import { respond, streamBody } from './respond.ts';
import { tagRequests, tapRangeRequests } from './tap.ts';

declare const self: ServiceWorkerGlobalScope;

const PREFIX = '/sws/v/';
const PREFETCH_SEGMENTS = 3;
const TAIL_MIN = 64 << 10; // ?tail=exact: the least fetched near the end, so trailing small reads cost one request
const t0 = performance.now();
const log = (m: string) => {
  const line = `[sws] +${Math.round(performance.now() - t0)}ms ${m}`;
  fetch('/log', { method: 'POST', body: line }).catch(() => {});
};

interface Session {
  demux: DemuxResult;
  source: RangeSource;
  clusters: ClusterIndex;
  size: number;
  plan: PlannedSegment[];
  playlist: string;
  init: Promise<Uint8Array>;
  initBytes: Uint8Array | null;
  lastIndex: number;
  done: Map<number, Promise<Uint8Array>>;
  queue: Promise<unknown>;
  window: AbortController;
  /** Segments to build ahead of each request (0 = build only what is asked for). */
  ahead: number;
  opts: Opts;
  /** For build.ts, used when exact or stream is on; otherwise playsvideo's processSegmentWithAbort builds. */
  ctx: BuildCtx;
}
interface Opts {
  ahead: number;
  exact: boolean;
  stream: boolean;
  tail: boolean;
  test: string | null;
}
const sessions = new Map<string, Promise<Session>>();

async function open(file: string, segSec: number, opts: Opts): Promise<Session> {
  const ts = performance.now();
  tagRequests('open');
  const url = opts.test ? `/${file}?r=${encodeURIComponent(opts.test)}` : `/${file}`;
  const { demux, source } = opts.tail ? await demuxUrlRanged(url, { tailMin: TAIL_MIN }) : await demuxUrlRanged(url);
  const clusters = await readClusterIndex(demux.input);
  const size = (await source.getSizeOrNull()) ?? 0;
  const index =
    (await buildMkvKeyframeIndexFromSource(source)) ?? (await getKeyframeIndex(demux.videoSink, demux.duration));
  const plan = buildSegmentPlan({
    keyframeTimestampsSec: index.keyframes.map((k) => k.timestamp),
    durationSec: index.duration,
    targetSegmentDurationSec: segSec,
  });
  const playlist = generateVodPlaylist({
    targetDuration: Math.ceil(Math.max(...plan.map((s) => s.durationSec))),
    mediaSequence: 0,
    mapUri: 'init.mp4',
    entries: plan.map((s) => ({ uri: `seg-${s.sequence}.m4s`, durationSec: s.durationSec })),
    endList: true,
  }).replace('#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-INDEPENDENT-SEGMENTS');
  const cues = opts.exact ? await videoCuePositions(demux) : null;
  const ctx: BuildCtx = { demux, plan, keyframes: index.keyframes.map((k) => k.timestamp), cues };
  log(
    `open ${file} seg=${segSec}s ahead=${opts.ahead} exact=${+opts.exact} stream=${+opts.stream} ${Math.round(performance.now() - ts)}ms video=${demux.videoDecoderConfig.codec} audio=${demux.audioDecoderConfig?.codec ?? '-'} segments=${plan.length} clusters=${clusters.length} videoCues=${cues?.size ?? '-'} tail=${opts.tail ? 'exact' : '4MiB'}`,
  );
  const s: Session = {
    demux,
    source,
    clusters,
    size,
    plan,
    playlist,
    init: Promise.resolve(new Uint8Array()),
    initBytes: null,
    lastIndex: -1,
    done: new Map(),
    queue: Promise.resolve(),
    window: new AbortController(),
    ahead: opts.ahead,
    opts,
    ctx,
  };
  // Segment 0's mux produces the init segment.
  s.init = segment(s, 0).then(() => {
    if (!s.initBytes) throw new Error('segment 0 produced no init segment');
    return s.initBytes;
  });
  return s;
}

function prefetch(s: Session, index: number): void {
  const first = s.plan[index];
  const last = s.plan[Math.min(s.plan.length - 1, index + PREFETCH_SEGMENTS - 1)];
  if (!first || !last || s.clusters.length === 0) return;
  const from = first.startSec - MAX_SEGMENT_KEYFRAME_REWIND_SEC - MAX_AUDIO_PREROLL_SEC;
  const range =
    exactRange(s, first, index + PREFETCH_SEGMENTS) ??
    clusterByteRange(s.clusters, from, last.startSec + last.durationSec, s.size);
  tagRequests(`pre ${index}`);
  if (range) s.source.prefetch(range[0], range[1], s.window.signal);
}

// Exact mode: from the cluster holding the first segment's keyframe to the cluster holding segment `upTo`'s keyframe
// (the file's end after the last segment): what collect.ts reads, nothing before, nothing after.
function exactRange(s: Session, first: PlannedSegment, upTo: number): [number, number] | null {
  if (!s.ctx.cues) return null;
  const from = cueAt(s.ctx.cues, first.startSec);
  const after = s.plan[upTo];
  const to = after ? cueAt(s.ctx.cues, after.startSec) : s.size;
  return from === undefined || to === undefined ? null : [from, to];
}

// One segment at a time: Mediabunny's sinks are shared.
// A request for segment N also queues N+1..N+ahead, so the player's next requests find them ready.
// Everything queued for a position the player has jumped away from is aborted, even mid-segment.
function segment(
  s: Session,
  index: number,
  signal?: AbortSignal,
  emit?: (fragment: Uint8Array) => void,
): Promise<Uint8Array> {
  if (index !== s.lastIndex + 1 && index !== s.lastIndex && s.lastIndex !== -1) {
    // A jump (seek): drop byte prefetches and queued builds for the old position.
    s.window.abort();
    s.window = new AbortController();
    keepDone(s, () => false);
  }
  s.lastIndex = index;
  const job = s.done.get(index) ?? build(s, index, s.ahead > 0 || !signal ? undefined : signal, emit);
  for (let k = index + 1; k <= Math.min(s.plan.length - 1, index + s.ahead); k++) if (!s.done.has(k)) build(s, k);
  // Keep only a few finished segments.
  keepDone(s, (k) => k >= index - 2 && k <= index + Math.max(4, s.ahead));
  return job;
}

// Drops finished segments that fail `keep`; segment 0 (it carries the init segment) always stays.
function keepDone(s: Session, keep: (index: number) => boolean): void {
  for (const k of s.done.keys()) if (k !== 0 && !keep(k)) s.done.delete(k);
}

const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) =>
    signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve(), { once: true }),
  );

// Queue one segment build. Without a request signal the result is cached for later requests,
// and only a jump (s.window) cancels it; segment 0 (the init segment) is never cancelled.
function build(
  s: Session,
  index: number,
  request?: AbortSignal,
  emit?: (fragment: Uint8Array) => void,
): Promise<Uint8Array> {
  prefetch(s, index);
  const jobSignal =
    index === 0 && !request ? undefined : AbortSignal.any([s.window.signal, ...(request ? [request] : [])]);
  const queued = performance.now();
  const run = s.queue.then(async () => {
    if (jobSignal?.aborted) throw new DOMException('abandoned', 'AbortError');
    tagRequests(`seg ${index}`);
    const ts = performance.now();
    const r = await make(s, index, jobSignal, emit);
    if (!s.initBytes) s.initBytes = r.init;
    const how = r.fragments ? ` fragments=${r.fragments} audio=${r.audioFrom}` : '';
    log(
      `seg ${index} ${request ? 'asked' : 'built'} ${Math.round(performance.now() - ts)}ms queued=${Math.round(ts - queued)}ms ${(r.media.byteLength / 1e6).toFixed(2)}MB${how}`,
    );
    return r.media;
  });
  // An abandoned build lets the next one start at once; it stops itself at its next abort check.
  s.queue = (jobSignal ? Promise.race([run, aborted(jobSignal)]) : run).catch(() => {});
  if (!request) {
    s.done.set(index, run);
    run.catch(() => {
      if (s.done.get(index) === run) s.done.delete(index);
    });
  }
  return run;
}

function make(s: Session, index: number, signal?: AbortSignal, emit?: (fragment: Uint8Array) => void) {
  return s.opts.exact || s.opts.stream ? buildSegment(s.ctx, index, signal, emit) : buildStock(s.ctx, index, signal);
}

// ?stream: the response starts at once and each fragment is written as soon as it is muxed.
function streamed(s: Session, n: number, req: Request): Response {
  return streamBody(
    (emit) => segment(s, n, n === 0 ? undefined : req.signal, emit),
    (first, done, parts) => log(`stream seg-${n} first=${first}ms done=${done}ms parts=${parts}`),
  );
}

// Multivariant wrapper declaring the stream's bitrate (Apple's authoring spec requires BANDWIDTH).
// ?bw scales the declared figure, to see how AVPlayer's start rule reacts.
function masterPlaylist(s: Session, url: URL): string {
  const avg = Math.round((s.size * 8) / s.demux.duration);
  const peak = Math.round(avg * Number(url.searchParams.get('bw') || 1.5));
  const vc = s.demux.videoDecoderConfig.codec.replace(/^hev1/, 'hvc1');
  const ac = s.demux.audioDecoderConfig?.codec === 'opus' ? 'Opus' : s.demux.audioDecoderConfig?.codec;
  const w = s.demux.videoTrack.displayWidth,
    h = s.demux.videoTrack.displayHeight;
  log(`master avg=${avg} declared=${peak}`);
  return `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-STREAM-INF:BANDWIDTH=${peak},AVERAGE-BANDWIDTH=${avg},CODECS="${[vc, ac].filter(Boolean).join(',')}",RESOLUTION=${w}x${h}\nindex.m3u8\n`;
}

// The session for one file at one segment length, opened on first use.
function session(key: string, file: string, segSec: number, url: URL, name: string): Promise<Session> {
  // ?fresh on the playlist (a new test page) drops every cached session, so each measured run starts cold, and
  // stops their byte prefetches and queued builds: the last test's leftovers would share the link with this one's start.
  if ((name === 'index.m3u8' || name === 'master.m3u8') && url.searchParams.has('fresh')) closeAll();
  const cached = sessions.get(key);
  if (cached) return cached;
  const q = url.searchParams;
  const p = open(file, segSec, {
    ahead: Number(q.get('ahead') || 0),
    exact: q.get('exact') === '1',
    stream: q.get('stream') === '1',
    tail: q.get('tail') === 'exact',
    test: q.get('r'),
  });
  sessions.set(key, p);
  p.catch(() => {
    if (sessions.get(key) === p) sessions.delete(key);
  });
  return p;
}

function closeAll(): void {
  for (const p of sessions.values()) p.then((s) => s.window.abort()).catch(() => {});
  sessions.clear();
}

async function answer(s: Session, name: string, url: URL, req: Request): Promise<Response> {
  if (name === 'index.m3u8') return respond(s.playlist, 'application/vnd.apple.mpegurl', req);
  if (name === 'master.m3u8') return respond(masterPlaylist(s, url), 'application/vnd.apple.mpegurl', req);
  if (name === 'init.mp4') return respond(await s.init, 'video/mp4', req);
  const n = Number(/^seg-(\d+)\.m4s$/.exec(name)?.[1] ?? Number.NaN);
  if (!Number.isInteger(n) || n < 0 || n >= s.plan.length) return new Response('no such segment', { status: 404 });
  if (s.opts.stream && !req.headers.has('range')) return streamed(s, n, req);
  return respond(await segment(s, n, n === 0 ? undefined : req.signal), 'video/mp4', req);
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (!url.pathname.startsWith(PREFIX)) return;
  const rest = url.pathname.slice(PREFIX.length);
  const slash = rest.lastIndexOf('/');
  const first = rest.indexOf('/');
  const segSec = Number(rest.slice(0, first));
  const file = decodeURIComponent(rest.slice(first + 1, slash));
  if (!(segSec >= 1 && segSec <= 10)) return;
  const name = rest.slice(slash + 1);
  e.respondWith(
    (async () => {
      const ts = performance.now();
      try {
        const s = await session(`${segSec}/${file}`, file, segSec, url, name);
        const res = await answer(s, name, url, e.request);
        log(`req ${name} range=${e.request.headers.get('range') ?? '-'} ${Math.round(performance.now() - ts)}ms`);
        return res;
      } catch (err) {
        const abandoned = (err as Error)?.name === 'AbortError';
        log(`req ${name} ${abandoned ? 'abandoned' : `FAILED ${String(err)}`} ${Math.round(performance.now() - ts)}ms`);
        return new Response(String(err), { status: abandoned ? 499 : 500 });
      }
    })(),
  );
});
tapRangeRequests(log);
log('sw started');
