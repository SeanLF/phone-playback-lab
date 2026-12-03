// What Safari's player reports after the first 2.5 s of play (#15): its audio tracks and the element's muted flag.
// A first picture does not say the sound is there; the track count does. Null where the browser does not say.
import type { DecodeEvent } from './events.ts';

export interface Decoded {
  audioTracks?: { length?: unknown };
  muted: boolean;
  currentTime: number;
}

const count = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.round(x) : null;

export function decodeSample(v: Decoded): Omit<DecodeEvent, 'type' | 'test' | 'arm'> {
  return {
    audioTracks: count(v.audioTracks?.length),
    muted: v.muted,
    atSec: Math.round(v.currentTime * 1000) / 1000,
  };
}

/** A sampler that reports once: `take` sends the first sample and ignores the rest. */
export function decodeOnce(v: Decoded, send: (e: Omit<DecodeEvent, 'test' | 'arm'> & { type: 'decode' }) => void) {
  let done = false;
  return {
    take() {
      if (done) return;
      done = true;
      send({ type: 'decode', ...decodeSample(v) });
    },
    // Waits ms and takes the sample, unless one was taken already.
    async takeIfMissed(ms: number) {
      if (done) return;
      await new Promise((r) => setTimeout(r, ms));
      this.take();
    },
  };
}
