import { describe, expect, it } from 'vitest';
import { askedJumps, DEFAULT_JUMPS, jumpTargets } from './test-media.ts';

describe('jumpTargets', () => {
  it('keeps the usual plan for a file of 28 min or more', () => {
    expect(jumpTargets(28 * 60, null)).toEqual(DEFAULT_JUMPS);
    expect(jumpTargets(2218.7, null)).toEqual([600, 1200, 300, 1500, 900]);
  });
  it('scales the plan to a shorter file, keeping its order and spread', () => {
    expect(jumpTargets(300, null)).toEqual([107, 214, 53, 267, 160]);
    expect(Math.max(...jumpTargets(60, null))).toBeLessThan(60);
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
