// Which frame callback ends a jump's timer. Pure, so the rule is tested without a browser.

/** The part of a frame callback the rule reads: its `now` (performance.now() clock) and the frame's own time. */
export interface FrameSeen {
  now: number;
  mediaTime: number;
}

/** A frame this close to the target (s) is the jump's picture, not the one playing before it. */
export const NEAR_TARGET_S = 2;

/** Whether this callback ends the jump: it came after the seek call and its frame is within 2 s of the target. */
export const endsJump = (f: FrameSeen, seekAt: number, target: number): boolean =>
  f.now >= seekAt && Math.abs(f.mediaTime - target) < NEAR_TARGET_S;

/** The first callback, in the order they came, that ends the jump; null: no frame was seen. */
export const jumpFrame = (frames: readonly FrameSeen[], seekAt: number, target: number): FrameSeen | null =>
  frames.find((f) => endsJump(f, seekAt, target)) ?? null;
