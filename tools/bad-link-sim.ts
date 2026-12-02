// A synthetic test of Safari's player (exact byte ranges) on the simulated bad link, as the HLS Service Worker
// would have logged it: the startup and five jumps, over a real file's segment layout. Nothing here was
// measured; every time comes from a model:
//   - the link (server/files.ts with --sim): each request waits 300–450 ms, then its bytes come at 15 Mbit/s,
//     each response on its own (the simulator throttles per response);
//   - the Service Worker (spikes/sw-hls/sw.ts): a request for segment N reads, in one range request, the bytes
//     of N to N+2 not already asked for; a segment is ready once its bytes are in, plus a short build;
//     a jump aborts every read for the old position;
//   - Safari: asks for one segment at a time, the next once the last is ready; keeps ~12 s of media ahead of
//     the playhead; shows the picture once 4 s of media past the target is ready (SAFARI_HLS), plus 30–150 ms;
//   - the page (ui/measure.ts): jumps 2.5 s after the last jump's picture.
import type { LoggedTest } from '../ui/fixtures/replay.ts';
import { neededSegments, SAFARI_HLS } from '../ui/load-progress.ts';

export interface Layout {
  startsSec: number[];
  /** Absolute offset of each segment's first cluster; a segment runs to the next one's (the last to `size`). */
  offsets: number[];
  endSec: number;
  size: number;
}

const BYTES_PER_MS = 15e6 / 8 / 1000;
const PREFETCH = 3;
const AHEAD_SEC = 12;
const MB = (n: number) => (n / 1e6).toFixed(2);

// Seeded, so the fixture is the same on every run (mulberry32).
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Read {
  who: string;
  kind: 'prefetch' | 'on-demand';
  off: number;
  len: number;
  start: number;
  firstByte: number;
  end: number;
}

export function simulate(l: Layout, targets: number[], seed = 1): LoggedTest {
  const rnd = random(seed);
  const between = (lo: number, hi: number) => lo + rnd() * (hi - lo);
  const lines: [number, string][] = [];
  const log = (at: number, m: string) => lines.push([at, `[sws] +${Math.round(at)}ms ${m}`]);
  const segEnd = (k: number) => l.offsets[k + 1] ?? l.size;
  const plan = { startsSec: l.startsSec, bytes: l.offsets.map((o, i) => segEnd(i) - o), endSec: l.endSec };
  let reads: Read[] = [];
  let asked = 0; // the end of the bytes asked for since the last jump

  const read = (who: string, kind: Read['kind'], off: number, len: number, start: number): Read => {
    const firstByte = start + between(300, 450);
    const r = { who, kind, off, len, start, firstByte, end: firstByte + len / BYTES_PER_MS };
    reads.push(r);
    return r;
  };
  const logRead = (r: Read, at: number, how: string) => {
    const got = at <= r.firstByte ? 0 : Math.min(r.len, Math.round((at - r.firstByte) * BYTES_PER_MS));
    const ttfb = at <= r.firstByte ? -1 : Math.round(r.firstByte - r.start);
    log(
      at,
      `in ${r.who} ${r.kind} off=${r.off} len=${MB(r.len)}MB got=${MB(got)}MB ttfb=${ttfb}ms ${Math.round(at - r.start)}ms ${how}`,
    );
  };
  // When byte `p - 1` has arrived, from whichever read carries it.
  const arrived = (p: number) => {
    const r = reads.find((x) => x.off < p && p <= x.off + x.len);
    return r ? r.firstByte + (p - r.off) / BYTES_PER_MS : Infinity;
  };
  // Safari asks for segment k at `at`; returns when the Service Worker hands it over.
  const serve = (k: number, at: number): number => {
    const upTo = segEnd(Math.min(l.startsSec.length - 1, k + PREFETCH - 1));
    const from = Math.max(asked, l.offsets[k] ?? 0);
    if (from < upTo) read(`pre ${k}`, 'prefetch', from, upTo - from, at);
    asked = Math.max(asked, upTo);
    return Math.max(at, arrived(segEnd(k))) + between(5, 40);
  };
  const handOver = (k: number, at: number, ready: number) => {
    const size = MB(segEnd(k) - (l.offsets[k] ?? 0));
    log(ready, `seg ${k} asked ${Math.round(ready - at)}ms queued=0ms ${size}MB fragments=1 audio=cluster`);
    log(ready, `req seg-${k}.m4s range=- ${Math.round(ready - at)}ms`);
    return ready;
  };
  // A read's log line at a jump at `at`: done before it, or cut off by it.
  const closeRead = (r: Read, at: number) => {
    if (r.end <= at) logRead(r, r.end, 'ok');
    else logRead(r, at + between(0, 3), r.firstByte < at ? 'aborted AbortError' : 'failed AbortError');
  };
  // A jump: every read still moving is aborted, and Safari's pending request is abandoned.
  const abort = (at: number, pending: { k: number; at: number } | null) => {
    for (const r of reads) closeRead(r, at);
    if (pending) log(at + between(0, 5), `req seg-${pending.k}.m4s abandoned ${Math.round(at - pending.at)}ms`);
    reads = [];
    asked = 0;
  };
  // From the position `fromSec`, asked for at `at`: the picture's time, and Safari's buffering until `until`.
  const play = (fromSec: number, at: number) => {
    const need = neededSegments(plan, fromSec, SAFARI_HLS.rule);
    let k = need[0] ?? 0;
    let t = at + between(5, 30);
    let picture = Infinity;
    return {
      picture: () => {
        for (; k <= (need.at(-1) ?? 0); k++) t = handOver(k, t, serve(k, t)) + between(2, 10);
        picture = t + between(30, 150);
        return picture;
      },
      // Keeps the buffer topped up until the jump at `until`; returns the request still pending then.
      buffer: (until: number) => {
        for (; k < l.startsSec.length; k++) {
          const due = Math.max(t, picture + ((l.startsSec[k] ?? 0) - fromSec - AHEAD_SEC) * 1000);
          if (due >= until) return null;
          const ready = serve(k, due);
          if (ready >= until) return { k, at: due };
          t = handOver(k, due, ready) + between(2, 10);
        }
        return null;
      },
    };
  };

  // Opening: the header (first 1 MiB), then the index in the last 4 MiB, then the startup.
  const head = read('open', 'on-demand', 0, 1 << 20, 0);
  const tail = read('open', 'on-demand', l.size - (4 << 20), 4 << 20, head.end);
  let position = play(0, tail.end + between(10, 30));
  let shown = position.picture();
  const jumps: LoggedTest['jumps'] = [];
  for (const to of targets) {
    const at = shown + between(2600, 2700);
    abort(at, position.buffer(at));
    position = play(to, at);
    shown = position.picture();
    jumps.push({ to, ms: Math.round(shown - at), at: Math.round(at) });
  }
  abort(shown + 2600, position.buffer(shown + 2600));
  lines.sort((a, b) => a[0] - b[0]);
  return {
    plan: { ...plan, firstOffset: l.offsets[0] ?? 0 },
    lines: lines.map(([, line]) => line),
    jumps,
  };
}
