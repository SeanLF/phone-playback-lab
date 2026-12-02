import { describe, expect, it } from 'vitest';
import type { LabEvent, Stored } from './events.ts';
import { mood, RESULT_FOR_MS, SLEEP_AFTER_MS } from './mood.ts';
import { reduce } from './round.ts';

const T0 = Date.parse('2026-12-02T18:00:00.000Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const fold = (events: [number, LabEvent][]) =>
  events.map(([s, e]): Stored => ({ ...e, at: at(s) })).reduce(reduce, null);
const plan: LabEvent = {
  type: 'plan',
  round: 'r',
  label: 'R',
  tests: [{ test: 'a1', page: 'sws/index.html?seg=2', label: '' }],
};
const startup: LabEvent = {
  type: 'startup',
  test: 'a1',
  arm: 'sws',
  firstFrameMs: 900,
  clock: 'presented',
  duration: 9,
  jumps: [],
};
const END = T0 + 10_000;

describe('mood', () => {
  it('measures while a round runs, from its plan on', () => {
    expect(mood(fold([[0, plan]]), T0, T0).pose).toBe('measuring');
    const running = fold([
      [0, plan],
      [1, { type: 'test-start', test: 'a1' }],
    ]);
    expect(mood(running, T0 + 3_600_000, T0)).toEqual({ pose: 'measuring', failed: 0, until: null });
  });

  it('cheers for a clean round and worries over failures, for ten minutes after it ends', () => {
    const clean = fold([
      [0, plan],
      [1, { type: 'test-start', test: 'a1' }],
      [2, startup],
      [10, { type: 'test-done', test: 'a1' }],
    ]);
    expect(mood(clean, END + 1, T0)).toEqual({ pose: 'cheer', failed: 0, until: END + RESULT_FOR_MS });
    const failed = fold([
      [0, plan],
      [1, { type: 'test-start', test: 'a1' }],
      [10, { type: 'test-failed', test: 'a1', reason: 'no picture' }],
    ]);
    expect(mood(failed, END + 1, T0)).toEqual({ pose: 'worried', failed: 1, until: END + RESULT_FOR_MS });
    expect(mood(failed, END + RESULT_FOR_MS, T0)).toEqual({ pose: 'idle', failed: 0, until: END + SLEEP_AFTER_MS });
  });

  it('sleeps thirty minutes after the round ended, also when the page opens later', () => {
    const clean = fold([
      [0, plan],
      [10, { type: 'test-done', test: 'a1' }],
    ]);
    const later = END + SLEEP_AFTER_MS;
    expect(mood(clean, later, later)).toEqual({ pose: 'sleep', failed: 0, until: null });
  });

  it('with no round known, idles from when the page opened, then sleeps', () => {
    expect(mood(null, T0, T0)).toEqual({ pose: 'idle', failed: 0, until: T0 + SLEEP_AFTER_MS });
    expect(mood(null, T0 + SLEEP_AFTER_MS, T0).pose).toBe('sleep');
  });
});
