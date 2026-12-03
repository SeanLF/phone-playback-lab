// What a round says so far, per variant and over time: who is ahead, what is being measured right
// now and for how long, and when the round should end. Pure: no DOM; times are epoch ms.
import { median } from 'simple-statistics';
import { pageLabel, testLabel } from './arms.ts';
import { finished, type RoundState, stops, type TestState } from './round.ts';

// Pages from before step-start existed: a jump starts this long after the page reported the previous
// stop (ui/measure.ts sleeps 2.5 s so the player is playing when it jumps).
const JUMP_GAP_MS = 2500;

interface JumpDot {
  id: string;
  ms: number;
}

export interface VariantStanding {
  key: string;
  label: string;
  planned: number;
  runs: number;
  firstPicture: number | null;
  typicalJump: number | null;
  // The slowest successful jump itself, and its dot's id on the strip.
  slowestJump: number | null;
  slowestId: string | null;
  failed: number;
  measured: number;
  jumps: JumpDot[];
  fastest: boolean;
}

const medianOrNull = (xs: number[]): number | null => (xs.length ? median(xs) : null);

function standing(key: string, tests: TestState[]): VariantStanding {
  const firsts: number[] = [];
  const jumps: JumpDot[] = [];
  let failed = 0;
  let measured = 0;
  for (const t of tests) {
    stops(t).forEach((s, i) => {
      if (s.failed) failed++;
      if (s.made || s.failed) measured++;
      if (s.failed || s.ms === null) return;
      if (s.kind === 'startup') firsts.push(s.ms);
      else jumps.push({ id: `${t.test}#${i}`, ms: s.ms });
    });
  }
  const ms = jumps.map((j) => j.ms);
  const slowest = jumps.reduce<JumpDot | null>((a, j) => (a && a.ms >= j.ms ? a : j), null);
  const lead = tests[0];
  return {
    key,
    label: lead ? testLabel(lead) : key,
    planned: tests.length,
    runs: tests.filter(finished).length,
    firstPicture: medianOrNull(firsts),
    typicalJump: medianOrNull(ms),
    slowestJump: slowest?.ms ?? null,
    slowestId: slowest?.id ?? null,
    failed,
    measured,
    jumps,
    fastest: false,
  };
}

// One standing per variant, in the order the round first runs them (stable: rows never reorder as
// results come in). The fastest typical jump is marked once two variants have one.
export function standings(r: RoundState): VariantStanding[] {
  const groups = new Map<string, TestState[]>();
  for (const t of r.tests) {
    const key = pageLabel(t.page);
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const out = [...groups].map(([key, tests]) => standing(key, tests));
  const timed = out.filter((v) => v.typicalJump !== null);
  if (timed.length > 1) {
    const best = Math.min(...timed.map((v) => v.typicalJump ?? Infinity));
    for (const v of timed) v.fastest = v.typicalJump === best;
  }
  return out;
}

const time = (at: string | null): number | null => (at ? Date.parse(at) : null);

export interface LiveStop {
  // Index into stops(t) of the stop being measured.
  index: number;
  // 'loading': the test page loads, its timer not started yet; 'waiting': the player plays before
  // the jump; 'measuring': the clock runs.
  phase: 'loading' | 'waiting' | 'measuring';
  elapsedMs: number;
}

// The stop the running test is on, and how long it has been measuring: from the phone's step-start
// (on the server's clock), so the Mac's clock matches the phone's. Before it, the first stop is
// loading the page and a jump is about to happen; no clock runs.
export function liveStop(t: TestState, now: number): LiveStop | null {
  if (t.status !== 'running') return null;
  const all = stops(t);
  const index = all.findIndex((s) => !s.made);
  if (index < 0) return null;
  const start = t.stepAt[index];
  if (start !== undefined) return { index, phase: 'measuring', elapsedMs: Math.max(0, now - start) };
  if (index === 0) return { index, phase: 'loading', elapsedMs: 0 };
  if (t.stepAt[0] !== undefined) return { index, phase: 'waiting', elapsedMs: 0 };
  // An older page that sends no step-start: guess the jump's start from its fixed pause.
  const prev = time(all[index - 1]?.at ?? null);
  if (prev === null) return { index, phase: 'waiting', elapsedMs: 0 };
  const since = now - prev - JUMP_GAP_MS;
  return since < 0 ? { index, phase: 'waiting', elapsedMs: 0 } : { index, phase: 'measuring', elapsedMs: since };
}

export interface Eta {
  // When the round should end; null until a test has finished to time it by.
  finishAt: number | null;
  leftMs: number | null;
}

// Remaining tests × the median test so far; the running test counts for what it has left.
export function eta(r: RoundState, now: number): Eta {
  const took = r.tests.flatMap((t) => {
    const a = time(t.startedAt),
      b = time(t.endedAt);
    return a !== null && b !== null && b >= a ? [b - a] : [];
  });
  const per = medianOrNull(took);
  if (per === null || r.tests.every(finished)) return { finishAt: null, leftMs: null };
  let left = 0;
  for (const t of r.tests) {
    if (t.status === 'waiting') left += per;
    else if (t.status === 'running') left += Math.max(0, per - (now - (time(t.startedAt) ?? now)));
  }
  return { finishAt: now + left, leftMs: left };
}
