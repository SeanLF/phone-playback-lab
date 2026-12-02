// How far along a start or a jump is, from the Service Worker's messages (ui/sw-stats-protocol.ts): a
// fraction that only moves forward, an estimate of the time left, and which of three phases it is in.
// Pure: no DOM, no timers; the caller passes every message and the current time (both timeOrigin-based ms).
//
// The fraction counts the source bytes of the segments the player waits for before it shows a picture, so
// it is a property of the player, not of the stream: see PlayerProfile.
import type { PlanMsg, SwStat } from './sw-stats-protocol.ts';

/** What a player waits for after a jump before its first picture: whole segments, or seconds of media. */
export type WaitRule = { kind: 'segments'; count: number } | { kind: 'seconds'; ahead: number };

export interface PlayerProfile {
  id: string;
  rule: WaitRule;
  /** Typical time from the last needed segment's hand-over to the picture (decode, present). */
  settleMs: number;
  /** False: the rule is a guess, not fitted to measured jumps. */
  calibrated: boolean;
}

// Safari's native HLS player (AVPlayer under WebKit; iPhone, iPad, Mac), fitted to the lab's 20 logged sws2x jumps
// on a simulated bad link (runs/round4.jsonl) and checked on Wi-Fi (runs/wifi5.jsonl). After a jump the picture
// came once about 4 s of media past the target had arrived, whatever the number of segments: 1 to 3 of them,
// since 2 s target segments are cut at keyframes and vary in length. "Target + 2 segments" put the picture
// before its last segment in 16 of 20 jumps; "4 s ahead" in 5 (the picture then still beats the ring to 100 %).
// settleMs: Safari's own time from the last needed segment to the picture, ~55 ms on the bad link and ~170 ms
// on Wi-Fi (median); 150 ms fits both best.
export const SAFARI_HLS: PlayerProfile = {
  id: 'safari-native-hls',
  rule: { kind: 'seconds', ahead: 4 },
  settleMs: 150,
  calibrated: true,
};

// hls.js over MediaSource (Chrome, Firefox, Safari): not measured. hls.js appends as segments arrive and the
// element starts at HAVE_FUTURE_DATA, so one segment is the starting guess.
export const HLSJS_MSE: PlayerProfile = {
  id: 'hlsjs-mse',
  rule: { kind: 'segments', count: 1 },
  settleMs: 150,
  calibrated: false,
};

type Phase = 'waiting for first byte' | 'downloading' | 'starting playback';
export interface LoadView {
  /** 0–1, never decreasing within a jump; 1 only once every needed segment was handed over. */
  fraction: number;
  /** Time left to the picture, or null with no throughput measured yet. */
  etaMs: number | null;
  phase: Phase;
}

interface Plan {
  startsSec: number[];
  bytes: number[];
  endSec: number;
}

/** The segment holding `sec`: the last one starting at or before it. */
export function segmentAt(plan: Plan, sec: number): number {
  let lo = 0;
  let hi = plan.startsSec.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((plan.startsSec[mid] ?? 0) <= sec) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The segments the player needs after a jump to `fromSec`, in order. */
export function neededSegments(plan: Plan, fromSec: number, rule: WaitRule): number[] {
  const n = plan.startsSec.length;
  const first = segmentAt(plan, fromSec);
  const out = [first];
  const end = (i: number) => plan.startsSec[i + 1] ?? plan.endSec;
  if (rule.kind === 'segments') {
    for (let i = first + 1; i < Math.min(n, first + rule.count); i++) out.push(i);
    return out;
  }
  let ahead = end(first) - fromSec;
  for (let i = first + 1; i < n && ahead < rule.ahead - 1e-3; i++) {
    out.push(i);
    ahead += end(i) - (plan.startsSec[i] ?? 0);
  }
  return out;
}

const ALPHA = 0.3;
const IDLE_MS = 500; // a gap this long between bytes means the link went idle: start a new window
const WINDOW_MS = 150; // the shortest span one throughput sample covers
const LOOKAHEAD = 3; // segments past the needed ones whose reads still count as current (sw.ts prefetches 3)

/** Bytes per ms over the bytes that moved recently (EWMA of ≥150 ms windows); idle gaps don't count. */
export class Throughput {
  rate: number | null = null;
  private last = new Map<number, number>();
  private lastAt = -Infinity;
  private winAt = 0;
  private acc = 0;

  add(seg: number, bytesSoFar: number, at: number): void {
    const prev = this.last.get(seg) ?? 0;
    this.last.set(seg, bytesSoFar);
    const delta = Math.max(0, bytesSoFar - prev);
    if (delta === 0) return;
    if (at - this.lastAt > IDLE_MS) {
      // The first bytes after a pause arrived at some unknown time since: open a window, count from here.
      this.winAt = at;
      this.acc = 0;
    } else this.acc += delta;
    this.lastAt = at;
    if (at - this.winAt >= WINDOW_MS) {
      const sample = this.acc / (at - this.winAt);
      this.rate = this.rate === null ? sample : this.rate + ALPHA * (sample - this.rate);
      this.winAt = at;
      this.acc = 0;
    }
  }
}

interface Jump {
  fromSec: number;
  at: number;
  needed: number[];
  fraction: number;
}

export class LoadProgress {
  readonly throughput = new Throughput();
  ttfbMs: number | null = null;
  private plan: Plan | null = null;
  private held = new Map<number, number>();
  private readyAt = new Map<number, number>();
  private jump: Jump | null = null;
  private pendingFrom: { fromSec: number; at: number } | null = null;
  private lastAt = 0;
  private readonly profile: PlayerProfile;

  constructor(profile: PlayerProfile = SAFARI_HLS) {
    this.profile = profile;
  }

  /** A jump (or the start) to `fromSec`, at time `at`: progress counts from zero again. */
  start(fromSec: number, at: number): void {
    this.lastAt = Math.max(this.lastAt, at);
    if (!this.plan) {
      this.pendingFrom = { fromSec, at };
      this.jump = null;
      return;
    }
    this.jump = { fromSec, at, needed: neededSegments(this.plan, fromSec, this.profile.rule), fraction: 0 };
  }

  feed(m: SwStat): void {
    this.lastAt = Math.max(this.lastAt, m.at);
    switch (m.type) {
      case 'plan':
        this.plan = planOf(m);
        if (this.pendingFrom) this.start(this.pendingFrom.fromSec, this.pendingFrom.at);
        this.pendingFrom = null;
        return;
      case 'bytes':
        this.held.set(m.seg, m.bytesSoFar);
        // Only reads for the current position: reads left over from before a jump share the link (or, on the
        // lab's simulated link, have their own), and say little about how fast the needed bytes come.
        if (this.current(m.seg)) this.throughput.add(m.seg, m.bytesSoFar, m.at);
        return;
      case 'segment-ready':
        this.readyAt.set(m.seg, m.at);
        return;
      case 'request-timing':
        this.ttfbMs = this.ttfbMs === null ? m.ttfbMs : this.ttfbMs + ALPHA * (m.ttfbMs - this.ttfbMs);
        return;
      case 'segment-request':
      case 'media-info':
        return;
    }
  }

  /** Where the current jump stands at `now`, or null when none is in progress (or no plan yet). */
  view(now: number): LoadView | null {
    const j = this.jump;
    const plan = this.plan;
    if (!j || !plan) return null;
    const { total, have, ready, flowing } = this.tally(j, plan);
    const raw = ready ? 1 : Math.min(0.99, total > 0 ? have / total : 0);
    j.fraction = Math.max(j.fraction, raw);
    const phase: Phase = ready ? 'starting playback' : flowing ? 'downloading' : 'waiting for first byte';
    const since = Math.max(0, now - this.lastAt);
    const left = (ms: number) => Math.max(0, ms - since);
    if (ready) return { fraction: j.fraction, etaMs: left(this.profile.settleMs), phase };
    const rate = this.throughput.rate;
    if (rate === null || rate <= 0) return { fraction: j.fraction, etaMs: null, phase };
    // One TTFB only while nothing has arrived yet. Adding one per segment not yet requested overestimated by
    // ~TTFB in the replays: sw.ts's prefetch for the target already reads the next segments in the same request.
    const ttfb = this.ttfbMs ?? 0;
    const eta = (total - have) / rate + (!flowing ? ttfb : 0) + this.profile.settleMs;
    return { fraction: j.fraction, etaMs: left(eta), phase };
  }

  // The needed segments' bytes (total, held), whether all were handed over since the jump, whether any arrived.
  private tally(j: Jump, plan: Plan) {
    let total = 0;
    let have = 0;
    let ready = true;
    for (const s of j.needed) {
      const size = plan.bytes[s] ?? 0;
      total += size;
      have += Math.min(size, this.held.get(s) ?? 0);
      if ((this.readyAt.get(s) ?? -Infinity) < j.at) ready = false;
    }
    return { total, have, ready, flowing: have > 0 };
  }

  // A segment at or just past what the player waits for (or anything, between jumps).
  private current(seg: number): boolean {
    const need = this.jump?.needed;
    if (!need) return true;
    return seg >= (need[0] ?? 0) && seg <= (need.at(-1) ?? 0) + LOOKAHEAD;
  }

  /** Ends the current jump (the picture is on screen). */
  end(): void {
    this.jump = null;
  }
}

function planOf(m: PlanMsg): Plan {
  return { startsSec: m.startsSec, bytes: m.bytes, endSec: m.endSec };
}
