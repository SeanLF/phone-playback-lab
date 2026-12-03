// What Safari's decoders have produced so far, from the counters it puts on the video element (#15): a first
// picture does not say the sound decoded. A counter the browser lacks reads as null, not zero.
import type { DecodeEvent } from './events.ts';

export interface Decoded {
  webkitAudioDecodedByteCount?: unknown;
  webkitVideoDecodedByteCount?: unknown;
  audioTracks?: { length?: unknown };
  muted: boolean;
  currentTime: number;
}

const count = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.round(x) : null;

export function decodeSample(v: Decoded): Omit<DecodeEvent, 'type' | 'test' | 'arm'> {
  return {
    audioBytes: count(v.webkitAudioDecodedByteCount),
    videoBytes: count(v.webkitVideoDecodedByteCount),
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
