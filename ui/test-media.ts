// What a test page plays and where it jumps when its URL doesn't say (?src=, ?seeks=). Pure: no DOM.

/** The default seek-test file, from `mise run media` (www/media/, served at /media/…). */
export const DEFAULT_SRC = 'media/long-h264-eac3.mkv';

/** Where the default plan jumps, as shares of the file's length: far forward, further, back near the start, near the end, the middle. */
const JUMP_SHARES = [0.35, 0.7, 0.2, 0.9, 0.55];
// A jump lands at least this far before the end, so it never asks for the last segment alone.
const END_MARGIN_SEC = 10;
// The default file's length (media/long-h264-eac3.mkv), for the placeholder plan below.
const DEFAULT_SRC_SEC = 2218.667;

/** `?seeks=` as numbers, or null when the URL doesn't give any. */
export function askedJumps(q: URLSearchParams): number[] | null {
  const raw = q.get('seeks');
  if (!raw) return null;
  const xs = raw.split(',').map(Number);
  return xs.every((x) => Number.isFinite(x) && x >= 0) ? xs : null;
}

/**
 * The jumps to make in a file of `durationSec`: the ones asked for (those inside the file), else the default
 * shares of its length, kept END_MARGIN_SEC before the end when the file is long enough for that.
 */
export function jumpTargets(durationSec: number, asked: number[] | null): number[] {
  if (!(durationSec > 0)) return [];
  if (asked) return asked.filter((t) => t < durationSec);
  const last = durationSec > 2 * END_MARGIN_SEC ? durationSec - END_MARGIN_SEC : durationSec;
  return JUMP_SHARES.map((share) => Math.min(Math.round(share * durationSec), Math.floor(last)));
}

/** The default file's plan: what pages show until a file's length names its own jumps. */
export const DEFAULT_JUMPS = jumpTargets(DEFAULT_SRC_SEC, null);

/**
 * The parts of the test page `?off=a,b` switches off, to bisect #29 (lost frame callbacks) on desktop WebKit;
 * none by default; a name no part has does nothing. trace: the media-event log (ui/media-trace.ts). marks: the performance.mark calls
 * (ui/measure.ts) and the observer of them (ui/report.ts). report: the state line. controls: the video's native
 * controls. raf: the jump's animation-frame loop, polled by a 16 ms timer instead. after: the decoder-state
 * read after each jump (ui/measure.ts afterJump). sw: no Service Worker; the video plays the static HLS
 * playlist at ?hls=.
 */

export function offParts(q: URLSearchParams): ReadonlySet<string> {
  return new Set((q.get('off') ?? '').split(',').filter(Boolean));
}
