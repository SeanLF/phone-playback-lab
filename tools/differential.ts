// Differential check of the HLS Service Worker: every variant a playlist query can select must serve the same
// segments as the plain path, sample for sample; the plain path's segment plan must be playsvideo's; and its
// samples must be the file's own packets, as ffmpeg reads them and as ffmpeg's HLS output carries them.
// ffmpeg runs here only, never on the Mac.
import { execFile } from 'node:child_process';
import { openAsBlob } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { demuxFile, getKeyframeIndex } from '@psv/pipeline/demux.js';
import { buildMkvKeyframeIndexFromBlob } from '@psv/pipeline/mkv-keyframe-index.js';
import { buildSegmentPlan } from '@psv/pipeline/segment-plan.js';
import { normalizedInit, readInit, readSegment, type Sample } from './fmp4.ts';
import { VARIANTS } from './media-recipes.ts';
import type { Played } from './sw-node.ts';

const run = promisify(execFile);
const SW = new URL('../spikes/sw-hls/sw.ts', import.meta.url);

/**
 * Every playlist query that selects a variant changing what a segment holds: each combination of the on/off
 * options sw.ts's session() reads (`name: q.get('key') === 'value'`), read from its source, so an option added there
 * is tested without editing this file. '' is the plain path.
 */
export async function variantQueries(source?: string): Promise<string[]> {
  const text = source ?? (await readFile(SW, 'utf8'));
  const flags = [...text.matchAll(/\w+: q\.get\('(\w+)'\) === '([^']+)'/g)].map(([, k, v]) => `${k}=${v}`);
  if (flags.length === 0) throw new Error("no options found in sw.ts's session()");
  const out: string[] = [];
  for (let mask = 0; mask < 1 << flags.length; mask++) out.push(flags.filter((_, i) => mask & (1 << i)).join('&'));
  return out;
}

export interface Seg {
  /** Where the segment sits: its playlist index, or its ffmpeg file name. */
  name: string;
  samples: Sample[];
  timescales: Record<string, number>;
  /** Each track's edit list shift, in its ticks (fmp4.ts's Track.edit). */
  edits: Record<string, number>;
}

/** The samples of each segment of a playback through the Service Worker. */
export function segmentsOf(p: Pick<Played, 'init' | 'segments'>): Seg[] {
  const tracks = readInit(p.init);
  const timescales = Object.fromEntries(tracks.map((t) => [t.kind, t.timescale]));
  const edits = Object.fromEntries(tracks.map((t) => [t.kind, t.edit]));
  return p.segments.map((b, i) => ({ name: `seg-${i}`, samples: readSegment(b, tracks), timescales, edits }));
}

/**
 * The first differing init byte after normalizing only creation and modification timestamps.
 */
export function initDifference(want: Uint8Array, got: Uint8Array): string | null {
  const [a, b] = [normalizedInit(want), normalizedInit(got)];
  if (a.length !== b.length) return `init length ${b.length}, want ${a.length}`;
  const at = a.findIndex((byte, i) => byte !== b[i]);
  return at < 0 ? null : `init byte ${at}: ${b[at]}, want ${a[at]}`;
}

const FIELDS = ['kind', 'dts', 'pts', 'duration', 'size', 'key', 'hash'] as const;
const show = (s: Sample | undefined) => (s ? FIELDS.map((f) => `${f}=${s[f]}`).join(' ') : 'none');

const only = (s: Seg, kind: Sample['kind']) => s.samples.filter((x) => x.kind === kind);
const same = (a: Sample, b: Sample) => FIELDS.every((f) => a[f] === b[f]);

/**
 * The first place a variant's segments would play differently from the plain path's, in words; null if nowhere.
 * Video: each segment carries exactly the plain segment's samples. Audio may be cut at a slightly different place
 * at a segment boundary (exact ranges read no cluster before the keyframe's), so: each segment's audio is a gap-free
 * run of the plain path's audio track, starting no later than one frame after its first video sample, and over all
 * segments every audio frame of the plain path is there. Anything else is a difference.
 */
export function firstDifference(want: Seg[], got: Seg[]): string | null {
  if (want.length !== got.length) return `${got.length} segments, want ${want.length}`;
  const all = trackSamples(want, 'audio');
  const at = new Map(all.map((s, n) => [s.dts, n]));
  const heard = new Set<number>();
  for (const [i, w] of want.entries()) {
    const g = got[i] as Seg;
    const diff = videoDifference(w, g) ?? audioRunDifference(g, all, at, heard);
    if (diff) return `${w.name} ${diff}`;
  }
  const missing = all.filter((_, n) => !heard.has(n));
  const first = missing[0];
  return first && want[0]
    ? `${missing.length} of ${all.length} audio frames missing, the first at ${toMs(first.pts, want[0], 'audio')} ms`
    : null;
}

function videoDifference(w: Seg, g: Seg): string | null {
  const [a, b] = [only(w, 'video'), only(g, 'video')];
  for (let k = 0; k < Math.max(a.length, b.length); k++) {
    const [x, y] = [a[k], b[k]];
    if (!x || !y || !same(x, y)) return `video sample ${k} of ${a.length}/${b.length}: got ${show(y)}, want ${show(x)}`;
  }
  return null;
}

// `g`'s audio against the plain path's audio track `all` (`at`: index by dts); marks the frames it holds in `heard`.
function audioRunDifference(g: Seg, all: Sample[], at: Map<number, number>, heard: Set<number>): string | null {
  const run = only(g, 'audio');
  for (const [k, s] of run.entries()) {
    const n = at.get(s.dts) ?? -1;
    const ref = all[n];
    if (!ref || !same(ref, s)) return `audio sample ${k}: ${show(s)} is not in the plain path's audio`;
    if (k > 0 && n !== (at.get((run[k - 1] as Sample).dts) ?? -2) + 1) return `audio sample ${k}: a gap before it`;
    heard.add(n);
  }
  const [v, s] = [only(g, 'video')[0], run[0]];
  if (v && s && toMs(s.pts, g, 'audio') > toMs(v.pts, g, 'video') + toMs(s.duration, g, 'audio') + 1)
    return `audio starts at ${toMs(s.pts, g, 'audio')} ms, video at ${toMs(v.pts, g, 'video')} ms`;
  return null;
}

const toMs = (t: number, s: Seg, kind: Sample['kind']) => Math.round((t * 1000) / (s.timescales[kind] ?? 1000));

/** Plan entries as [start, duration] in seconds, rounded to the millisecond. */
export type Plan = [number, number][];
const ms = (x: number) => Math.round(x * 1000) / 1000;

/** The plan a playlist lists: each entry's start (the sum of those before it) and duration. */
export function playlistPlan(m3u8: string): Plan {
  let at = 0;
  return [...m3u8.matchAll(/#EXTINF:([\d.]+),/g)].map(([, d]) => {
    const entry: [number, number] = [ms(at), ms(Number(d))];
    at += Number(d);
    return entry;
  });
}

/**
 * The plan playsvideo's player makes for the file (its worker's handleRemuxPipeline): keyframes from the Matroska
 * Cues, or from the demuxed packets when there are none, then buildSegmentPlan. Also the keyframes it used.
 */
export async function playsvideoPlan(path: string, segSec: number): Promise<{ plan: Plan; keyframes: number[] }> {
  const demux = await demuxFile(path);
  try {
    const index =
      (await buildMkvKeyframeIndexFromBlob(await openAsBlob(path))) ??
      (await getKeyframeIndex(demux.videoSink, demux.duration));
    const keyframes = index.keyframes.map((k) => k.timestamp);
    const plan = buildSegmentPlan({
      keyframeTimestampsSec: keyframes,
      durationSec: index.duration,
      targetSegmentDurationSec: segSec,
    });
    return { plan: plan.map((s) => [ms(s.startSec), ms(s.durationSec)]), keyframes: keyframes.map(ms) };
  } finally {
    demux.dispose();
  }
}

/** A 30 s file encoded like the default test file (its recipe's video and audio settings), from ffmpeg's test sources. */
export async function shortFile(dir: string): Promise<string> {
  const recipe = VARIANTS.find((v) => v.file === 'long-h264-eac3.mkv');
  if (!recipe) throw new Error('no recipe for the default test file');
  const out = join(dir, 'short.mkv');
  await run('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=30'],
    ...['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=30', '-ac', '2'],
    ...recipe.args,
    out,
  ]);
  return out;
}

/** Video keyframe times (s) as ffprobe reads them from the file. */
export async function ffprobeKeyframes(path: string): Promise<number[]> {
  const { stdout } = await run(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', path],
    { maxBuffer: 1 << 28 },
  );
  return stdout
    .split('\n')
    .filter((l) => l.includes('K'))
    .map((l) => ms(Number(l.split(',')[0])))
    .sort((a, b) => a - b);
}

/** One track's packets as ffprobe reads them from the file, in file (decode) order, with SHA-1s of their bytes. */
export async function ffprobePackets(path: string, kind: 'video' | 'audio'): Promise<Timed[]> {
  const { stdout } = await run(
    'ffprobe',
    [
      ...['-v', 'error', '-select_streams', `${kind[0]}:0`, '-show_data_hash', 'SHA160'],
      ...['-show_entries', 'packet=pts_time,size,flags,data_hash', '-of', 'csv=p=0', path],
    ],
    { maxBuffer: 1 << 30 },
  );
  return stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [pts, size, flags, hash] = line.split(',');
      return {
        kind,
        ms: Math.round(Number(pts) * 1000),
        size: Number(size),
        key: flags?.[0] === 'K',
        hash: hash?.replace('SHA160:', '').slice(0, 12) ?? '',
      };
    });
}

/** ffmpeg's own HLS output for the file (fMP4 segments, stream copy) in `dir`: its segments' samples and its plan. */
export async function ffmpegHls(path: string, segSec: number, dir: string): Promise<{ segments: Seg[]; plan: Plan }> {
  const list = join(dir, 'index.m3u8');
  await run('ffmpeg', [
    ...['-v', 'error', '-i', path, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy'],
    ...['-f', 'hls', '-hls_time', String(segSec), '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4'],
    ...['-hls_fmp4_init_filename', 'init.mp4', '-hls_segment_filename', join(dir, 'seg-%d.m4s'), list],
  ]);
  const m3u8 = await readFile(list, 'utf8');
  const names = m3u8.split('\n').filter((l) => l.endsWith('.m4s'));
  const init = await readFile(join(dir, 'init.mp4'));
  const segments = segmentsOf({ init, segments: await Promise.all(names.map((n) => readFile(join(dir, n)))) });
  return { segments: segments.map((s, i) => ({ ...s, name: names[i] ?? s.name })), plan: playlistPlan(m3u8) };
}

export interface Timed {
  kind: Sample['kind'];
  /** Presentation time in whole milliseconds. */
  ms: number;
  size: number;
  key: boolean;
  hash: string;
}

/**
 * One track's samples across all segments, in decode order, each once: a sample carried by two segments (an audio
 * frame repeated at a boundary) must be the same bytes both times.
 */
function trackSamples(segments: Seg[], kind: Sample['kind']): Sample[] {
  const seen = new Map<number, Sample>();
  for (const seg of segments)
    for (const s of seg.samples) {
      if (s.kind !== kind) continue;
      const had = seen.get(s.dts);
      if (had && !same(had, s)) throw new Error(`${seg.name}: two different ${kind} samples at dts ${s.dts}`);
      seen.set(s.dts, s);
    }
  return [...seen.values()].sort((a, b) => a.dts - b.dts);
}

/**
 * trackSamples() with the time each is shown (presentation time less the edit list's shift) in milliseconds, so
 * outputs with different timescales and edit lists compare.
 */
export function track(segments: Seg[], kind: Sample['kind']): Timed[] {
  const first = segments[0];
  if (!first) return [];
  return trackSamples(segments, kind).map((s) => ({
    kind,
    ms: toMs(s.pts - (first.edits[kind] ?? 0), first, kind),
    size: s.size,
    key: s.key,
    hash: s.hash,
  }));
}

/** How much later `got`'s track starts than `want`'s, in ms. */
export const trackOffset = (want: Timed[], got: Timed[]): number => (got[0]?.ms ?? 0) - (want[0]?.ms ?? 0);

/**
 * The first sample where two tracks differ, in words; null if they hold the same samples at the same times, once
 * `got` is moved back by `offsetMs` (null: times not compared). Times may differ by 1 ms (whole milliseconds).
 */
export function firstTrackDifference(want: Timed[], got: Timed[], offsetMs: number | null = 0): string | null {
  const n = Math.max(want.length, got.length);
  for (let i = 0; i < n; i++) {
    const a = want[i];
    const b = got[i];
    const late = offsetMs !== null && a && b && Math.abs(a.ms + offsetMs - b.ms) > 1;
    if (!a || !b || late || a.size !== b.size || a.key !== b.key || a.hash !== b.hash)
      return `sample ${i} of ${want.length}/${got.length}: got ${JSON.stringify(b)}, want ${JSON.stringify(a)}`;
  }
  return null;
}
