// What the idle page's red panda shows about the lab (ui/idle.ts draws it). Pure: no DOM; times are
// epoch ms. A running round: measuring. Just ended: cheer, or worried when a test had a failure.
// Ten minutes after the last round ended (or with no round known): idle, blinking. Thirty: asleep.
import { endedAt } from './pill.ts';
import { progress, type RoundState } from './round.ts';

export const RESULT_FOR_MS = 10 * 60_000;
export const SLEEP_AFTER_MS = 30 * 60_000;

export type Pose = 'measuring' | 'cheer' | 'worried' | 'idle' | 'sleep';

export interface Mood {
  pose: Pose;
  // Tests with a failed measurement, when the round just ended with some.
  failed: number;
  // When the mood next changes on its own (null: only a new event changes it).
  until: number | null;
}

// since: when the page started listening, the clock for sleep when no round is known.
export function mood(r: RoundState | null, now: number, since: number): Mood {
  const p = r ? progress(r) : null;
  if (r && p && !p.ended) return { pose: 'measuring', failed: 0, until: null };
  const end = (r && endedAt(r)) ?? since;
  if (r && p && now - end < RESULT_FOR_MS)
    return {
      pose: p.failedRuns ? 'worried' : 'cheer',
      failed: p.failedRuns,
      until: end + RESULT_FOR_MS,
    };
  if (now - end < SLEEP_AFTER_MS) return { pose: 'idle', failed: 0, until: end + SLEEP_AFTER_MS };
  return { pose: 'sleep', failed: 0, until: null };
}
