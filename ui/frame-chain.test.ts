import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { startChain } from './frame-chain.ts';

// A video that only records its frame-callback requests, and lets the test fire the pending ones (one frame each).
function fakeVideo() {
  let next = 0;
  const pending = new Map<number, VideoFrameRequestCallback>();
  const requests: number[] = [];
  const video = {
    requestVideoFrameCallback(cb: VideoFrameRequestCallback) {
      const handle = ++next;
      requests.push(handle);
      pending.set(handle, cb);
      return handle;
    },
    cancelVideoFrameCallback(handle: number) {
      pending.delete(handle);
    },
  } as unknown as HTMLVideoElement;
  // Fires every pending callback once, as a frame would; a callback may request the next one.
  const frame = (now: number) => {
    const due = [...pending];
    pending.clear();
    for (const [, cb] of due) cb(now, { mediaTime: now / 1000, presentationTime: now } as VideoFrameCallbackMetadata);
  };
  return { video, requests, frame, pending };
}

describe('frame-callback chain', () => {
  it('requests no further callbacks once stopped, even when a frame was already due', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 20 }), fc.integer({ min: 0, max: 5 }), (before, after) => {
        const { video, requests, frame } = fakeVideo();
        const chain = startChain(video);
        for (let i = 0; i < before; i++) frame(i * 16);
        chain.stop();
        const stoppedAt = requests.length;
        for (let i = 0; i < after; i++) frame(1000 + i * 16);
        expect(requests.length).toBe(stoppedAt);
      }),
    );
  });

  it('cancels the callback it has pending when it is stopped', () => {
    const { video, pending, frame } = fakeVideo();
    const chain = startChain(video);
    frame(0);
    expect(pending.size).toBe(1);
    chain.stop();
    expect(pending.size).toBe(0);
    frame(16);
    expect(pending.size).toBe(0);
  });
});
