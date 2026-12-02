// Every state change of the video element, timestamped, into the test's log (#29): which of seeking,
// seeked, waiting, stalled, playing or pause came after a jump that showed no picture. timeupdate and
// progress are left out (several a second).
const EVENTS = [
  'loadstart',
  'loadedmetadata',
  'loadeddata',
  'canplay',
  'canplaythrough',
  'play',
  'playing',
  'pause',
  'waiting',
  'stalled',
  'suspend',
  'seeking',
  'seeked',
  'ended',
  'emptied',
  'abort',
  'error',
  'ratechange',
  'resize',
] as const;

export function traceMedia(v: HTMLVideoElement, log: (line: string) => void, t0 = performance.now()): void {
  for (const type of EVENTS)
    v.addEventListener(type, () =>
      log(
        `media ${type} +${Math.round(performance.now() - t0)}ms time=${v.currentTime.toFixed(2)} ready=${v.readyState}`,
      ),
    );
}
