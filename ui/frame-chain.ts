// One requestVideoFrameCallback chain kept running for a whole test (the default; ?chain=0 turns it off, ui/measure.ts).
import { endsJump } from './jump-frame.ts';

// One request-again frame-callback chain. waitFor: the next callback that ends the jump (endsJump) goes to `got`.
export interface Chain {
  waitFor(seekAt: number, target: number, got: (now: number, md: VideoFrameCallbackMetadata) => void): void;
  stop(): void;
}

export function startChain(v: HTMLVideoElement): Chain {
  let handle = 0;
  let stopped = false;
  let want: { seekAt: number; target: number; got: (now: number, md: VideoFrameCallbackMetadata) => void } | null =
    null;
  const cb: VideoFrameRequestCallback = (now, md) => {
    if (stopped) return;
    if (want && endsJump({ now, mediaTime: md.mediaTime }, want.seekAt, want.target)) {
      const { got } = want;
      want = null;
      got(now, md);
    }
    handle = v.requestVideoFrameCallback(cb);
  };
  handle = v.requestVideoFrameCallback(cb);
  return {
    waitFor(seekAt, target, got) {
      want = { seekAt, target, got };
    },
    stop() {
      stopped = true;
      want = null;
      v.cancelVideoFrameCallback(handle);
    },
  };
}
