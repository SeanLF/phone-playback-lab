// A round as its events describe it so far: which test runs, what each measured, what failed.
// One fold over the event stream, shared by the phone's pill, the Mac's live page and the results
// file, so all three count the same way. Pure: no DOM.
import { median } from 'simple-statistics';
import type { DecodeEvent, JumpEvent, LabEvent, StartupEvent } from './events.ts';
import { DEFAULT_JUMPS } from './test-media.ts';

// interrupted: cut short by the phone (test-interrupted); such a test leaves `tests` for `interrupted`.
type Status = 'waiting' | 'running' | 'done' | 'failed' | 'interrupted';

export interface TestState {
  test: string;
  page: string;
  label: string;
  status: Status;
  startedAt: string | null;
  // When it finished (done or failed), as the server stamped it.
  endedAt: string | null;
  startup: (StartupEvent & { at: string | null }) | null;
  // What the decoders had produced after 2.5 s of play (the decode event), for ui/formats.ts.
  decode: DecodeEvent | null;
  jumps: (JumpEvent & { at: string | null })[];
  // When each stop's timer started on the phone (step-start events), by stop index (0: the load),
  // in epoch ms on the server's clock. Empty for rounds from before step-start existed.
  stepAt: Record<number, number>;
  reason: string | null;
}

export interface RoundState {
  round: string;
  label: string;
  // The tests that count, in run order; a re-queued test's retry is at the end.
  tests: TestState[];
  // Tests the phone cut short (screen off, connection lost): kept for the record, not counted.
  interrupted: TestState[];
}

// One measurement point of a test: its startup or one jump, made or still expected.
export interface Stop {
  kind: 'startup' | 'jump';
  to: number | null;
  ms: number | null;
  // made: the page reported it; failed: reported without a picture, stalled, or never reported by a
  // finished test.
  made: boolean;
  failed: boolean;
  why: string | null;
  at: string | null;
}

type Timed = LabEvent & { at?: string };

export const finished = (t: TestState) => t.status === 'done' || t.status === 'failed';

// After a server restart, a reconnecting stream replays the round without its plan, so jumps the page already
// holds come again. The server's stamp tells a repeat from a second jump to the same target.
function addJump(t: TestState, e: JumpEvent, at: string | null): void {
  if (at === null || !t.jumps.some((j) => j.at === at && j.to === e.to)) t.jumps.push({ ...e, at });
}

function apply(t: TestState, e: Timed): void {
  const at = e.at ?? null;
  switch (e.type) {
    case 'test-start':
      t.status = 'running';
      t.startedAt = at;
      break;
    case 'startup':
      t.startup = { ...e, at };
      break;
    case 'decode':
      t.decode = e;
      break;
    case 'jump':
      addJump(t, e, at);
      break;
    case 'step-start':
      if (at) t.stepAt[e.step === 'load' ? 0 : (e.jump ?? 0)] = Date.parse(at) - (e.agoMs ?? 0);
      break;
    case 'test-done':
      if (!finished(t)) {
        t.status = 'done';
        t.endedAt = at;
      }
      break;
    case 'test-failed':
      // The first reason is the cause; later ones are its fallout.
      if (t.status !== 'failed') t.reason = e.reason;
      if (!finished(t)) t.endedAt = at;
      t.status = 'failed';
      break;
  }
}

const waiting = (test: string, page: string, label: string): TestState => ({
  test,
  page,
  label,
  status: 'waiting',
  startedAt: null,
  endedAt: null,
  startup: null,
  decode: null,
  jumps: [],
  stepAt: {},
  reason: null,
});

// The round after one more event. A plan starts a new round; events for tests outside it are ignored.
// An interrupted test moves out of `tests`, and its retry joins the end of them.
export function reduce(state: RoundState | null, e: Timed): RoundState | null {
  if (e.type === 'plan')
    return {
      round: e.round,
      label: e.label,
      tests: e.tests.map(({ test, page, label }) => waiting(test, page, label)),
      interrupted: [],
    };
  if (!state || !('test' in e) || e.test === undefined) return state;
  const i = state.tests.findIndex((x) => x.test === e.test);
  const t = state.tests[i];
  if (!t) return state;
  if (e.type !== 'test-interrupted') apply(t, e);
  else if (!finished(t)) {
    state.tests.splice(i, 1);
    state.interrupted.push({ ...t, status: 'interrupted', reason: e.reason, endedAt: e.at ?? null });
    state.tests.push(waiting(e.retry, t.page, t.label));
  }
  return state;
}

export function stops(t: TestState): Stop[] {
  const over = finished(t);
  const lost = t.reason ?? 'no result';
  const s = t.startup;
  const first: Stop = s
    ? {
        kind: 'startup',
        to: null,
        ms: s.firstFrameMs,
        made: true,
        failed: s.firstFrameMs === null || s.firstFrameMs < 0,
        at: s.at,
        why: null,
      }
    : { kind: 'startup', to: null, ms: null, made: false, failed: over, why: over ? lost : null, at: null };
  if (first.made && first.failed) first.why = 'no picture';
  // Until its startup event names them, a test is assumed to make the default jumps.
  const targets = s?.jumps ?? DEFAULT_JUMPS;
  const seen = new Set<number>();
  const jumps = targets.map((to): Stop => {
    // A target may repeat; each report answers the first expected stop it hasn't answered yet.
    const j = t.jumps.find((x, i) => x.to === to && !seen.has(i));
    if (!j) return { kind: 'jump', to, ms: null, made: false, failed: over, why: over ? lost : null, at: null };
    seen.add(t.jumps.indexOf(j));
    const why = j.stalled ? 'stalled after the jump' : j.ms === null || j.ms < 0 ? 'no picture' : null;
    return { kind: 'jump', to, ms: j.ms, made: true, failed: why !== null, why, at: j.at };
  });
  return [first, ...jumps];
}

export interface TestSummary {
  firstPicture: number | null;
  typicalJump: number | null;
  slowestJump: number | null;
  failed: number;
  why: string[];
}

export function summary(t: TestState): TestSummary {
  const all = stops(t);
  const ok = all.flatMap((s) => (s.kind === 'jump' && !s.failed && s.ms !== null ? [s.ms] : []));
  const bad = all.filter((s) => s.failed);
  const first = all[0];
  return {
    firstPicture: first && !first.failed ? first.ms : null,
    typicalJump: ok.length ? median(ok) : null,
    slowestJump: ok.length ? Math.max(...ok) : null,
    failed: bad.length,
    why: [...new Set(bad.map((s) => s.why ?? '?'))],
  };
}

export interface Progress {
  total: number;
  // 1-based position of the running (or last started) test; 0 before the first starts.
  test: number;
  // Of the running test: whether startup reported, jumps reported so far and expected.
  startup: boolean;
  jump: number;
  jumps: number;
  // Tests running now: more than one when the round runs tests at once (tools/run.ts --concurrency).
  running: number;
  // Share of the round's stops that are over, 0..1.
  fraction: number;
  ended: boolean;
  // Tests with at least one failed measurement.
  failedRuns: number;
}

export function progress(r: RoundState): Progress {
  let started = 0;
  r.tests.forEach((t, i) => {
    if (t.status !== 'waiting') started = i + 1;
  });
  const current = r.tests[started - 1];
  const now = current ? stops(current) : [];
  const per = r.tests.map((t) => (finished(t) ? 1 : stops(t).filter((s) => s.made).length / stops(t).length));
  return {
    total: r.tests.length,
    test: started,
    startup: now[0]?.made ?? false,
    jump: now.filter((s) => s.kind === 'jump' && s.made).length,
    jumps: now.filter((s) => s.kind === 'jump').length,
    running: r.tests.filter((t) => t.status === 'running').length,
    fraction: per.reduce((a, b) => a + b, 0) / Math.max(1, r.tests.length),
    ended: r.tests.every(finished),
    failedRuns: r.tests.filter((t) => summary(t).failed > 0).length,
  };
}
