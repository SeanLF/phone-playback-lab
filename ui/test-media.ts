// What a test page plays and where it jumps when its URL doesn't say (?src=, ?seeks=). Pure: no DOM.

/** The default seek-test file, from `mise run media` (www/media/, served at /media/…). */
export const DEFAULT_SRC = 'media/long-h264-eac3.mkv';

/** The jump plan for a file of 28 min or more, in seconds. */
export const DEFAULT_JUMPS = [600, 1200, 300, 1500, 900];
const FULL_SEC = 28 * 60;

/** `?seeks=` as numbers, or null when the URL doesn't give any. */
export function askedJumps(q: URLSearchParams): number[] | null {
  const raw = q.get('seeks');
  if (!raw) return null;
  const xs = raw.split(',').map(Number);
  return xs.every((x) => Number.isFinite(x) && x >= 0) ? xs : null;
}

/**
 * The jumps to make in a file of `durationSec`: the ones asked for (those inside the file), else the default
 * plan, scaled down to the file's length when it is shorter than 28 min so the jumps keep their spread.
 */
export function jumpTargets(durationSec: number, asked: number[] | null): number[] {
  if (!(durationSec > 0)) return [];
  if (asked) return asked.filter((t) => t < durationSec);
  if (durationSec >= FULL_SEC) return DEFAULT_JUMPS;
  return DEFAULT_JUMPS.map((t) => Math.floor((t * durationSec) / FULL_SEC));
}
