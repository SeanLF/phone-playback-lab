// What the phone's pill says about a round (ui/remote-app.ts draws it). Pure: no DOM; times are epoch ms.
import { progress, type RoundState } from './round.ts';

// How long a finished round's result stays on the pill before it goes back to Ready.
export const DONE_FOR_MS = 60_000;

export type Pill =
  | { state: 'running'; text: string; fraction: number }
  // failed: tests with a failed measurement (shown only when > 0); until: when it turns Ready.
  | { state: 'done'; text: string; failed: number; until: number }
  | { state: 'ready' };

// When the round's last test ended, as the server stamped it.
export const endedAt = (r: RoundState): number | null => {
  const ends = r.tests.flatMap((t) => (t.endedAt ? [Date.parse(t.endedAt)] : []));
  return ends.length ? Math.max(...ends) : null;
};

export function pill(r: RoundState, now: number): Pill {
  const p = progress(r);
  if (p.ended) {
    const end = endedAt(r);
    if (end === null || now - end >= DONE_FOR_MS) return { state: 'ready' };
    return {
      state: 'done',
      text: p.failedRuns ? `Round done · ${p.failedRuns} failed` : `Round done · ${p.total} tests`,
      failed: p.failedRuns,
      until: end + DONE_FOR_MS,
    };
  }
  if (p.test === 0) return { state: 'running', text: `${p.total} tests planned`, fraction: p.fraction };
  // With tests at once, the latest one's step would mislead: say how many run instead.
  const step =
    p.running > 1
      ? `${p.running} running`
      : !p.startup
        ? 'Starting'
        : p.jump < p.jumps
          ? `Jump ${p.jump + 1} of ${p.jumps}`
          : 'Finishing';
  // Not the test's variant: its name is too long for the phone's pill, and the Mac's live run page shows it.
  return {
    state: 'running',
    text: `Test ${p.test} of ${p.total} · ${step}`,
    fraction: p.fraction,
  };
}
