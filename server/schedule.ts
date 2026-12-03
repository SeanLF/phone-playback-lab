// When each test of a round starts, and in which of the phone's slots (iframes), when up to
// `concurrency` tests run at once. Tests start in plan order, each in the lowest free slot, and no
// two starts are closer than `staggerMs` (with more than one slot): a slot freed by a finished test is refilled once the
// stagger since the last start has passed. Pure: the caller owns the clock and reports completions.
import { MAX_SLOTS } from '../ui/slots.ts';

export interface Options {
  concurrency: number;
  staggerMs: number;
}

export interface Slots {
  // busy[slot]: the index of the test running there, or null.
  busy: (number | null)[];
  // The next test to start, as an index into the plan.
  next: number;
  lastStartAt: number | null;
}

export type Decision =
  | { kind: 'start'; test: number; slot: number }
  // Nothing may start before this time (the stagger), unless a test ends first.
  | { kind: 'wait'; until: number }
  // Every slot is busy, or no test is left but some still run: wait for a test to end.
  | { kind: 'blocked' }
  | { kind: 'done' };

export function slots(concurrency: number, max = MAX_SLOTS): Slots {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > max)
    throw new Error(`concurrency must be 1 to ${max}`);
  return { busy: Array<number | null>(concurrency).fill(null), next: 0, lastStartAt: null };
}

// What to do at `now` with `total` tests in the plan.
export function decide(s: Slots, total: number, opt: Options, now: number): Decision {
  const free = s.busy.indexOf(null);
  if (s.next >= total) return s.busy.some((t) => t !== null) ? { kind: 'blocked' } : { kind: 'done' };
  if (free === -1) return { kind: 'blocked' };
  // One slot: the next test starts as the last ends, as rounds always did.
  const earliest = s.lastStartAt === null || s.busy.length === 1 ? now : s.lastStartAt + opt.staggerMs;
  if (earliest > now) return { kind: 'wait', until: earliest };
  return { kind: 'start', test: s.next, slot: free };
}

export function started(s: Slots, slot: number, now: number): Slots {
  const busy = [...s.busy];
  busy[slot] = s.next;
  return { busy, next: s.next + 1, lastStartAt: now };
}

export function ended(s: Slots, slot: number): Slots {
  const busy = [...s.busy];
  busy[slot] = null;
  return { ...s, busy };
}

export interface Placed {
  test: number;
  slot: number;
  start: number;
  end: number;
}

// The whole round's schedule if test i takes durations[i] ms: the same rules as a live round, for
// tests and for estimating a round's length.
export function simulate(durations: number[], opt: Options): Placed[] {
  let s = slots(opt.concurrency);
  const placed: Placed[] = [];
  const running: Placed[] = [];
  let now = 0;
  for (;;) {
    for (const p of running.filter((r) => r.end <= now)) {
      s = ended(s, p.slot);
      running.splice(running.indexOf(p), 1);
    }
    const d = decide(s, durations.length, opt, now);
    if (d.kind === 'done') return placed.sort((a, b) => a.test - b.test);
    if (d.kind === 'start') {
      const p = { test: d.test, slot: d.slot, start: now, end: now + (durations[d.test] ?? 0) };
      placed.push(p);
      running.push(p);
      s = started(s, d.slot, now);
      continue;
    }
    const firstEnd = Math.min(...running.map((r) => r.end));
    now = d.kind === 'wait' ? Math.min(d.until, firstEnd) : firstEnd;
  }
}
