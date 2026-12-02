import { describe, expect, it } from 'vitest';
import { decide, ended, type Options, simulate, slots, started } from './schedule.ts';

const one: Options = { concurrency: 1, staggerMs: 8000 };
const three: Options = { concurrency: 3, staggerMs: 8000 };

describe('simulate', () => {
  it('runs one test after another at concurrency 1, with no stagger between them', () => {
    expect(simulate([20_000, 3000, 18_000], one)).toEqual([
      { test: 0, slot: 0, start: 0, end: 20_000 },
      { test: 1, slot: 0, start: 20_000, end: 23_000 },
      { test: 2, slot: 0, start: 23_000, end: 41_000 },
    ]);
  });

  it('staggers the first starts and refills a slot when its test ends', () => {
    // Wi-Fi-like tests of ~20 s: the first three start 8 s apart; slot 0 frees at 20 s and the 4th
    // test starts there at 24 s, the stagger after the 3rd.
    const s = simulate([20_000, 20_000, 20_000, 20_000, 20_000], three);
    expect(s.map(({ slot, start }) => [slot, start])).toEqual([
      [0, 0],
      [1, 8000],
      [2, 16_000],
      [0, 24_000],
      [1, 32_000],
    ]);
  });

  it('starts tests in plan order, each in the lowest free slot', () => {
    // Test 0 is slow (cellular) and holds slot 0; test 1 fails fast, so test 2 reuses its slot 1.
    const s = simulate([100_000, 5000, 30_000, 10_000, 1000], three);
    expect(s).toEqual([
      { test: 0, slot: 0, start: 0, end: 100_000 },
      { test: 1, slot: 1, start: 8000, end: 13_000 },
      { test: 2, slot: 1, start: 16_000, end: 46_000 },
      { test: 3, slot: 2, start: 24_000, end: 34_000 },
      { test: 4, slot: 2, start: 34_000, end: 35_000 },
    ]);
  });

  it('never runs more than the concurrency, and keeps every start a stagger apart', () => {
    const durations = [23_000, 17_000, 52_000, 118_000, 40_000, 16_000, 70_000, 30_000, 84_000, 55_000, 99_000, 91_000];
    for (const opt of [one, three, { concurrency: 2, staggerMs: 3000 }]) {
      const s = simulate(durations, opt);
      expect(s.map((p) => p.test)).toEqual(durations.map((_, i) => i));
      const starts = s.map((p) => p.start).sort((a, b) => a - b);
      for (let i = 1; i < starts.length; i++)
        expect((starts[i] ?? 0) - (starts[i - 1] ?? 0)).toBeGreaterThanOrEqual(opt.concurrency > 1 ? opt.staggerMs : 0);
      for (const p of s) {
        const overlapping = s.filter((q) => q.start <= p.start && q.end > p.start);
        expect(overlapping.length).toBeLessThanOrEqual(opt.concurrency);
        expect(new Set(overlapping.map((q) => q.slot)).size).toBe(overlapping.length);
      }
    }
  });

  it('is faster with more slots when tests outlast the stagger', () => {
    const durations = Array<number>(12).fill(20_000);
    const length = (opt: Options) => Math.max(...simulate(durations, opt).map((p) => p.end));
    expect(length(one)).toBe(240_000);
    expect(length(three)).toBe(11 * 8000 + 20_000);
  });
});

describe('decide', () => {
  it('waits out the stagger, blocks while every slot is busy, and is done once all ended', () => {
    let s = slots(2);
    const opt = { concurrency: 2, staggerMs: 8000 };
    expect(decide(s, 3, opt, 0)).toEqual({ kind: 'start', test: 0, slot: 0 });
    s = started(s, 0, 0);
    expect(decide(s, 3, opt, 1000)).toEqual({ kind: 'wait', until: 8000 });
    expect(decide(s, 3, opt, 8000)).toEqual({ kind: 'start', test: 1, slot: 1 });
    s = started(s, 1, 8000);
    expect(decide(s, 3, opt, 30_000)).toEqual({ kind: 'blocked' });
    s = ended(s, 1);
    expect(decide(s, 3, opt, 30_000)).toEqual({ kind: 'start', test: 2, slot: 1 });
    s = started(s, 1, 30_000);
    s = ended(s, 0);
    expect(decide(s, 3, opt, 31_000)).toEqual({ kind: 'blocked' });
    s = ended(s, 1);
    expect(decide(s, 3, opt, 32_000)).toEqual({ kind: 'done' });
  });

  it('refuses a concurrency outside 1 to 3', () => {
    expect(() => slots(0)).toThrow();
    expect(() => slots(4)).toThrow();
    expect(() => slots(1.5)).toThrow();
  });
});
