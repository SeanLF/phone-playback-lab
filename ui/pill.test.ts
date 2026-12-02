import { describe, expect, it } from 'vitest';
import type { LabEvent, Stored } from './events.ts';
import { DONE_FOR_MS, pill } from './pill.ts';
import { reduce } from './round.ts';

const T0 = Date.parse('2026-12-02T18:00:00.000Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const fold = (events: [number, LabEvent][]) => {
  const r = events.map(([s, e]): Stored => ({ ...e, at: at(s) })).reduce(reduce, null);
  if (!r) throw new Error('no round');
  return r;
};
const A = 'psvm/index.html?src=media/clip-hevc-ac3.mkv&arm=current';
const plan: LabEvent = {
  type: 'plan',
  round: 'r',
  label: 'R',
  tests: [
    { test: 'a1', page: A, label: '' },
    { test: 'b1', page: 'sws/index.html?seg=2', label: '' },
  ],
};
const startup: LabEvent = {
  type: 'startup',
  test: 'a1',
  arm: 'current',
  firstFrameMs: 900,
  clock: 'presented',
  duration: 9,
  jumps: [1, 2],
};
// Both tests run; each reports its first picture and makes no jumps, so a1 is clean.
const ended = (last: LabEvent): [number, LabEvent][] => [
  [0, plan],
  [1, { type: 'test-start', test: 'a1' }],
  [2, { ...startup, jumps: [] }],
  [3, { type: 'test-done', test: 'a1' }],
  [4, { type: 'test-start', test: 'b1' }],
  [5, { ...startup, test: 'b1', jumps: [] }],
  [10, last],
];

describe('pill', () => {
  it('names the running test and its step', () => {
    expect(pill(fold([[0, plan]]), T0)).toEqual({ state: 'running', text: '2 tests planned', fraction: 0 });
    const r = fold([
      [0, plan],
      [1, { type: 'test-start', test: 'a1' }],
    ]);
    expect(pill(r, T0)).toMatchObject({ text: 'Test 1 of 2 · playsvideo · Starting' });
    expect(
      pill(
        fold([
          [0, plan],
          [1, { type: 'test-start', test: 'a1' }],
          [2, startup],
        ]),
        T0,
      ),
    ).toMatchObject({
      text: 'Test 1 of 2 · playsvideo · Jump 1 of 2',
    });
  });

  it('says how many run when tests run at once', () => {
    const r = fold([
      [0, plan],
      [1, { type: 'test-start', test: 'a1' }],
      [2, startup],
      [3, { type: 'test-start', test: 'b1' }],
    ]);
    expect(pill(r, T0)).toMatchObject({ text: 'Test 2 of 2 · Safari · 2 running' });
  });

  it('says Done with the run count, and failures only when there are some', () => {
    const ok = fold(ended({ type: 'test-done', test: 'b1' }));
    expect(pill(ok, T0 + 11_000)).toEqual({
      state: 'done',
      text: 'Done · 2 runs',
      failed: 0,
      until: T0 + 10_000 + DONE_FOR_MS,
    });
    // b1 fails before its first picture.
    const bad = fold(ended({ type: 'test-failed', test: 'b1', reason: 'no picture' }).filter(([s]) => s !== 5));
    expect(pill(bad, T0 + 11_000)).toMatchObject({ state: 'done', text: 'Done · 2 runs', failed: 1 });
  });

  it('goes back to Ready a minute after the round ended, also when replayed later', () => {
    const r = fold(ended({ type: 'test-done', test: 'b1' }));
    expect(pill(r, T0 + 10_000 + DONE_FOR_MS - 1).state).toBe('done');
    expect(pill(r, T0 + 10_000 + DONE_FOR_MS)).toEqual({ state: 'ready' });
    expect(pill(r, T0 + 3_600_000)).toEqual({ state: 'ready' });
  });
});
