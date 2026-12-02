import { describe, expect, it } from 'vitest';
import { bufferedAhead } from './stats-overlay.ts';

const ranges = (...r: [number, number][]): TimeRanges =>
  ({ length: r.length, start: (i: number) => r[i]?.[0] ?? 0, end: (i: number) => r[i]?.[1] ?? 0 }) as TimeRanges;

describe('bufferedAhead', () => {
  it('measures to the end of the range holding the playhead', () => {
    expect(bufferedAhead(ranges([0, 10], [600, 604.5]), 600.5)).toBeCloseTo(4);
    expect(bufferedAhead(ranges([0, 10]), 3)).toBe(7);
  });
  it('is 0 outside every range, and just after a jump lands a hair before one', () => {
    expect(bufferedAhead(ranges([0, 10]), 20)).toBe(0);
    expect(bufferedAhead(ranges(), 0)).toBe(0);
    expect(bufferedAhead(ranges([600, 602]), 599.98)).toBeCloseTo(2.02);
  });
});
