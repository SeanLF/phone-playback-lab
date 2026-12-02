// Turns the HLS Service Worker's own log lines (spikes/sw-hls: tap.ts's "in …" range reads, sw.ts's
// "req seg-N" answers) into the messages of ui/sw-stats-protocol.ts, as the Service Worker would have sent
// them, so logged rounds can be replayed through ui/load-progress.ts. Times stay on the SW's clock.
//
// The log has one line per read, at its end, with offset, bytes received, TTFB and duration. Bytes are
// spread evenly between the first byte and the end of the read (the log has nothing finer), sampled every
// 100 ms as the real sender is throttled to, and mapped onto segments by file offset: a read for segment N
// often carries N+1 and N+2 too.
import type { SwStat } from '../sw-stats-protocol.ts';

export interface LoggedTest {
  /** Segment table: start of each segment (s), its source bytes, the first segment's file offset, the end. */
  plan: { startsSec: number[]; bytes: number[]; firstOffset: number; endSec: number };
  /** Raw "[sws] +Nms …" lines, as logged. */
  lines: string[];
  /** Each jump: target (s), time to first picture (ms, null: none), start on the SW clock (ms). */
  jumps: { to: number; ms: number | null; at: number }[];
}

const RE_LINE = /^\[sws\] \+(\d+)ms (.*)$/;
const RE_IN =
  /^in \S+(?: \d+)? (?:prefetch|on-demand) off=(\d+) len=[\d.]+MB got=([\d.]+)MB ttfb=(-?\d+)ms (\d+)ms (\S+)/;
const RE_REQ = /^req seg-(\d+)\.m4s (?:range=\S+ )?(abandoned |FAILED .* )?(\d+)ms$/;
const STEP_MS = 100;
// The jump's start is estimated from beacon times; reads for the new position start within this of it.
const SLACK_MS = 100;

/** Every message the logged session implies, in time order (the plan first, at the first line's time). */
export function replayMessages(t: LoggedTest): SwStat[] {
  const out: SwStat[] = [];
  const arrivals: Arrival[] = [];
  let first = Infinity;
  for (const line of t.lines) {
    const p = parseLine(line);
    if (!p) continue;
    first = Math.min(first, p.start);
    out.push(...p.msgs);
    if (p.arrival) arrivals.push(p.arrival);
  }
  const held = new Holdings(t.plan.firstOffset, t.plan.bytes);
  out.push(
    ...bytesMessages(
      arrivals,
      held,
      t.jumps.map((j) => j.at),
    ),
  );
  out.sort((a, b) => a.at - b.at);
  const { startsSec, bytes, endSec } = t.plan;
  return [{ type: 'plan', startsSec, bytes, endSec, at: Number.isFinite(first) ? first : 0 }, ...out];
}

interface Arrival {
  start: number;
  off: number;
  got: number;
  /** First and last byte times: bytes arrive evenly in between. */
  from: number;
  to: number;
}

// One log line: a range read (its timing, and its bytes as an arrival) or a segment answer (request, ready).
function parseLine(line: string): { start: number; msgs: SwStat[]; arrival?: Arrival } | null {
  const m = RE_LINE.exec(line);
  const end = Number(m?.[1]);
  const body = m?.[2] ?? '';
  const r = RE_IN.exec(body);
  if (r) {
    const [off, gotMb, ttfb, dur] = [Number(r[1]), Number(r[2]), Number(r[3]), Number(r[4])];
    const start = end - dur;
    const got = Math.round(gotMb * 1e6);
    if (ttfb < 0 || got === 0) return { start, msgs: [] };
    return {
      start,
      msgs: [{ type: 'request-timing', ttfbMs: ttfb, bytes: got, ms: dur, at: end }],
      arrival: { start, off, got, from: start + ttfb, to: end },
    };
  }
  const q = RE_REQ.exec(body);
  if (!q) return null;
  const seg = Number(q[1]);
  const start = end - Number(q[3]);
  const msgs: SwStat[] = [{ type: 'segment-request', seg, at: start }];
  if (!q[2]) msgs.push({ type: 'segment-ready', seg, at: end });
  return { start, msgs };
}

// Segment spans in the file, and how many bytes of each a byte range covers.
class Holdings {
  private readonly offsets: number[] = [];
  readonly sizes: number[];
  constructor(firstOffset: number, sizes: number[]) {
    this.sizes = sizes;
    let o = firstOffset;
    for (const b of sizes) {
      this.offsets.push(o);
      o += b;
    }
  }
  private segOf(off: number): number {
    let i = 0;
    while (i + 1 < this.offsets.length && (this.offsets[i + 1] ?? Infinity) <= off) i++;
    return i;
  }
  /** Adds [off, off + n) to `into`, per segment. */
  spread(off: number, n: number, into: Map<number, number>): void {
    for (let s = this.segOf(off), at = off; at < off + n && s < this.offsets.length; s++) {
      const segEnd = (this.offsets[s] ?? 0) + (this.sizes[s] ?? 0);
      const take = Math.min(off + n, segEnd) - at;
      if (take > 0) into.set(s, (into.get(s) ?? 0) + take);
      at = segEnd;
    }
  }
}

// Bytes of a read received by time t.
const receivedBy = (a: Arrival, t: number) =>
  t >= a.to ? a.got : Math.round((a.got * (t - a.from)) / (a.to - a.from));

// Bytes held per segment at time t. A jump drops what the Service Worker held for the old position (sw.ts
// aborts its window), so only reads started since the latest jump count.
function heldAt(t: number, arrivals: Arrival[], h: Holdings, jumps: number[]): Map<number, number> {
  const since = jumps.filter((j) => j <= t).at(-1) ?? -Infinity;
  const held = new Map<number, number>();
  for (const a of arrivals) if (t > a.from && a.start >= since - SLACK_MS) h.spread(a.off, receivedBy(a, t), held);
  return held;
}

// Cumulative bytes held per segment, sampled every STEP_MS while any read is moving; a segment no longer
// held goes back to 0.
function bytesMessages(arrivals: Arrival[], h: Holdings, jumps: number[]): SwStat[] {
  const times = new Set<number>(jumps);
  for (const a of arrivals) {
    for (let t = a.from + STEP_MS; t < a.to; t += STEP_MS) times.add(Math.round(t));
    times.add(a.to);
  }
  const out: SwStat[] = [];
  const last = new Map<number, number>();
  for (const t of [...times].sort((x, y) => x - y)) out.push(...changes(t, heldAt(t, arrivals, h, jumps), h, last));
  return out;
}

// A message per segment whose held count changed since `last` (updated in place).
function changes(t: number, held: Map<number, number>, h: Holdings, last: Map<number, number>): SwStat[] {
  const out: SwStat[] = [];
  for (const seg of last.keys()) if (!held.has(seg)) held.set(seg, 0);
  for (const [seg, n] of held) {
    const v = Math.min(n, h.sizes[seg] ?? n);
    if (v !== last.get(seg)) out.push({ type: 'bytes', seg, bytesSoFar: v, at: t });
    if (v > 0) last.set(seg, v);
    else last.delete(seg);
  }
  return out;
}
