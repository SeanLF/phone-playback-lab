import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { endsJump, type FrameSeen, jumpFrame, NEAR_TARGET_S } from './jump-frame.ts';

const frame = fc.record({
  now: fc.double({ min: 0, max: 1e6, noNaN: true }),
  mediaTime: fc.double({ min: 0, max: 1e4, noNaN: true }),
});
const frames = fc.array(frame, { maxLength: 40 });
const seekAt = fc.double({ min: 0, max: 1e6, noNaN: true });
const target = fc.double({ min: 0, max: 1e4, noNaN: true });

describe('jumpFrame', () => {
  it('never ends the jump on a callback from before the seek call', () => {
    fc.assert(
      fc.property(frames, seekAt, target, (fs, s, t) => {
        const hit = jumpFrame(fs, s, t);
        if (hit) expect(hit.now).toBeGreaterThanOrEqual(s);
        expect(
          jumpFrame(
            fs.map((f) => ({ ...f, now: s - 1 - f.now })),
            s,
            t,
          ),
        ).toBeNull();
      }),
    );
  });

  it('ends on the first callback after the seek whose frame is near the target', () => {
    fc.assert(
      fc.property(frames, frames, seekAt, target, (before, after, s, t) => {
        const far = (f: FrameSeen): FrameSeen => ({ now: s + f.now, mediaTime: t + NEAR_TARGET_S + 1 + f.mediaTime });
        const hit: FrameSeen = { now: s + 5, mediaTime: t + 1.9 };
        const stale = before.map((f) => ({ now: s - 1 - f.now, mediaTime: t }));
        const seq = [...stale, ...after.map(far), hit, ...after];
        expect(jumpFrame(seq, s, t)).toBe(hit);
      }),
    );
  });

  it('sees no frame when none is near the target, or the list is empty', () => {
    expect(jumpFrame([], 0, 100)).toBeNull();
    fc.assert(
      fc.property(frames, seekAt, target, (fs, s, t) => {
        const farOnly = fs.map((f) => ({ now: f.now, mediaTime: t + NEAR_TARGET_S + 0.5 + f.mediaTime }));
        expect(jumpFrame(farOnly, s, t)).toBeNull();
      }),
    );
  });

  it('treats exactly 2 s away as not near, and the seek instant as after', () => {
    expect(endsJump({ now: 10, mediaTime: 102 }, 10, 100)).toBe(false);
    expect(endsJump({ now: 10, mediaTime: 101.999 }, 10, 100)).toBe(true);
    expect(endsJump({ now: 9.999, mediaTime: 100 }, 10, 100)).toBe(false);
  });
});
