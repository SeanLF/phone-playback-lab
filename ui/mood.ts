// What the idle page's red panda shows about the lab (server/screens.ts sends it to the phone as a view). Pure: no DOM; times are
// epoch ms. A running round: measuring. Just ended: cheer, or worried when a test had a failure.
// Ten minutes after the last round ended (or with no round known): idle, blinking. Thirty: asleep.
import { endedAt } from './pill.ts';
import { type Progress, progress, type RoundState } from './round.ts';

export const RESULT_FOR_MS = 10 * 60_000;
export const SLEEP_AFTER_MS = 30 * 60_000;

export type Pose = 'measuring' | 'cheer' | 'worried' | 'idle' | 'sleep';

interface RoundMood {
  pose: Pose;
  // Tests with a failed measurement, when the round just ended with some.
  failed: number;
}

export interface Mood extends RoundMood {
  // When the mood next changes on its own (null: only a new event changes it).
  until: number | null;
}

export const poseLine: Record<Pose, string> = {
  measuring: 'Testing',
  cheer: 'Round done',
  worried: 'Round done',
  idle: 'Ready',
  sleep: 'Ready',
};

// The Mac keeps the round in view; the phone adds idle and sleep timers around the same poses.
export function roundMood(p: Pick<Progress, 'ended' | 'failedRuns'> | null): RoundMood {
  if (!p) return { pose: 'idle', failed: 0 };
  if (!p.ended) return { pose: 'measuring', failed: 0 };
  return { pose: p.failedRuns ? 'worried' : 'cheer', failed: p.failedRuns };
}

// since: when the page started listening, the clock for sleep when no round is known.
export function mood(r: RoundState | null, now: number, since: number): Mood {
  const p = r ? progress(r) : null;
  if (p && !p.ended) return { ...roundMood(p), until: null };
  const end = (r && endedAt(r)) ?? since;
  if (r && p && now - end < RESULT_FOR_MS) return { ...roundMood(p), until: end + RESULT_FOR_MS };
  if (now - end < SLEEP_AFTER_MS) return { ...roundMood(null), until: end + SLEEP_AFTER_MS };
  return { pose: 'sleep', failed: 0, until: null };
}
