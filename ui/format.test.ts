import { describe, expect, it } from 'vitest';
import { fmtClock, fmtMs } from './format.ts';

describe('fmtMs', () => {
  it('writes every duration in whole milliseconds, grouped', () => {
    expect(fmtMs(399.4)).toBe('399 ms');
    expect(fmtMs(922)).toBe('922 ms');
    expect(fmtMs(999.6)).toBe('1,000 ms');
    expect(fmtMs(6200)).toBe('6,200 ms');
    expect(fmtMs(0)).toBe('0 ms');
  });
  it('says what is missing instead of a number', () => {
    expect(fmtMs(null)).toBe('–');
    expect(fmtMs(-1)).toBe('No frame seen');
  });
});

describe('fmtClock', () => {
  it('writes m:ss, and h:mm:ss past an hour', () => {
    expect(fmtClock(300)).toBe('5:00');
    expect(fmtClock(3725)).toBe('1:02:05');
  });
});
