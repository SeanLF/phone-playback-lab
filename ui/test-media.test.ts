import { describe, expect, it } from 'vitest';
import { askedJumps, DEFAULT_JUMPS, jumpTargets } from './test-media.ts';

describe('jumpTargets', () => {
  it('jumps to the same shares of any length', () => {
    expect(jumpTargets(2218.667, null)).toEqual([777, 1553, 444, 1997, 1220]);
    expect(jumpTargets(300, null)).toEqual([105, 210, 60, 270, 165]);
    expect(DEFAULT_JUMPS).toEqual(jumpTargets(2218.667, null));
  });
  it('keeps every jump 10 s before the end of a file long enough for that', () => {
    expect(Math.max(...jumpTargets(60, null))).toBe(50);
    expect(Math.max(...jumpTargets(15, null))).toBeLessThan(15);
  });
  it('makes the jumps asked for, inside the file only', () => {
    expect(jumpTargets(300, [10, 290, 400])).toEqual([10, 290]);
  });
  it('makes none before the duration is known', () => {
    expect(jumpTargets(Number.NaN, null)).toEqual([]);
  });
});

describe('askedJumps', () => {
  it('reads ?seeks=, ignoring a malformed list', () => {
    expect(askedJumps(new URLSearchParams('seeks=5,10'))).toEqual([5, 10]);
    expect(askedJumps(new URLSearchParams(''))).toBeNull();
    expect(askedJumps(new URLSearchParams('seeks=5,x'))).toBeNull();
  });
});
