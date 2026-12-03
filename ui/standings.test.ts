import { describe, expect, it } from 'vitest';
import { armLabel, pageArm, pageLabel } from './arms.ts';
import type { LabEvent, Stored } from './events.ts';
import { reduce } from './round.ts';
import { eta, liveStop, standings } from './standings.ts';

const T0 = Date.parse('2026-12-02T18:00:00.000Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
// Events stamped at the given second.
const fold = (events: [number, LabEvent][]) =>
  events.map(([s, e]): Stored => ({ ...e, at: at(s) })).reduce(reduce, null);

const A = 'psvm/index.html?src=media/clip-hevc-ac3.mkv&arm=current';
const B = 'sws/index.html?seg=2&exact=1';
const plan: LabEvent = {
  type: 'plan',
  round: 'r',
  label: 'R',
  tests: [
    { test: 'a1', page: A, label: '' },
    { test: 'b1', page: B, label: '' },
    { test: 'a2', page: A, label: '' },
  ],
};
// The arm a test's page records: its label comes from it, not from its URL (testLabel).
const armOf = (test: string) => pageArm(test.startsWith('a') ? A : B);
const startup = (test: string, ms: number | null): LabEvent => ({
  type: 'startup',
  test,
  arm: armOf(test),
  firstFrameMs: ms,
  clock: 'presented',
  duration: 9,
  jumps: [1, 2],
});
const jump = (test: string, to: number, ms: number | null): LabEvent => ({
  type: 'jump',
  test,
  arm: armOf(test),
  to,
  ms,
  advanceMs: ms,
  landed: to,
  stalled: false,
  clock: 'presented',
  wasPaused: false,
  dropped: 0,
});

describe('variant names', () => {
  it('names a variant by how it differs from Safari with 2 s segments', () => {
    expect(pageLabel(A)).toBe('playsvideo');
    expect(armLabel('psv')).toBe('playsvideo');
    expect(armLabel('sws2')).toBe('Safari');
    expect(pageLabel(B)).toBe('Safari, exact ranges, frame-callback chain');
    expect(armLabel('sws1')).toBe('Safari, 1 s segments');
    expect(armLabel('sws2a2')).toBe('Safari, builds ahead');
    expect(armLabel('sws2s')).toBe('Safari, streamed segments');
    expect(armLabel('sws4xa3bw1.5')).toBe('Safari, 4 s segments, exact ranges, builds 3 ahead, bitrate ×1.5');
    expect(pageLabel('sws/index.html?seg=2&exact=1&tail=exact')).toBe(
      'Safari, exact ranges, small index read, frame-callback chain',
    );
    expect(pageArm('sws/index.html?seg=2&exact=1&tail=exact&r=t1')).toBe('sws2xt-chain');
    expect(armLabel('sws2xts')).toBe('Safari, exact ranges, small index read, streamed segments');
    expect(pageArm('sws/index.html?seg=2&exact=1&tail=exact&index=early&pre0=1')).toBe('sws2xtep-chain');
    expect(armLabel('sws2xte')).toBe('Safari, exact ranges, small index read, index early');
    expect(armLabel('sws2xtp')).toBe('Safari, exact ranges, small index read, prefetch after header');
    expect(pageLabel('sws/index.html?exact=1&tail=exact&pre0=1&r=t1')).toBe(
      'Safari, exact ranges, small index read, prefetch after header, frame-callback chain',
    );
  });
  it('keeps startup flags in custom arm ids, matching what the test page reports', () => {
    expect(pageArm('psvm/?arm=current')).toBe('current');
    expect(pageArm('psvm/?arm=')).toBe('psv');
    expect(pageArm('sws/?arm=custom')).toBe('custom-chain');
    expect(pageArm('sws/?arm=custom&index=early')).toBe('custom-index-early-chain');
    expect(pageArm('sws/?arm=custom&pre0=1')).toBe('custom-pre0-chain');
    expect(pageArm('sws/?arm=custom&index=early&pre0=1')).toBe('custom-index-early-pre0-chain');
  });
  it('keeps query keys no variant covers, and unknown arms as they are', () => {
    expect(pageLabel('sws/index.html?seg=2&probe=1')).toBe('Safari, frame-callback chain, probe=1');
    expect(armLabel('mystery')).toBe('mystery');
  });
});

describe('standings', () => {
  it('groups tests by variant in run order and marks the fastest typical jump', () => {
    const r = fold([
      [0, plan],
      [1, { type: 'test-start', test: 'a1' }],
      [2, startup('a1', 900)],
      [5, jump('a1', 1, 4000)],
      [8, jump('a1', 2, null)],
      [9, { type: 'test-done', test: 'a1' }],
      [10, { type: 'test-start', test: 'b1' }],
      [11, startup('b1', 700)],
      [14, jump('b1', 1, 2000)],
    ]);
    const s = r ? standings(r) : [];
    expect(s.map((v) => [v.label, v.planned, v.runs, v.typicalJump, v.failed, v.fastest])).toEqual([
      ['playsvideo', 2, 1, 4000, 1, false],
      ['Safari, exact ranges, frame-callback chain', 1, 0, 2000, 0, true],
    ]);
    expect(s[0]?.jumps).toEqual([{ id: 'a1#1', ms: 4000 }]);
    // The slowest jump is a real jump (a dot on the strip), not a percentile.
    expect(s.map((v) => [v.slowestJump, v.slowestId])).toEqual([
      [4000, 'a1#1'],
      [2000, 'b1#1'],
    ]);
  });
});

describe('live stop and finish estimate', () => {
  const r = fold([
    [0, plan],
    [0, { type: 'test-start', test: 'a1' }],
    [20, { type: 'test-done', test: 'a1' }],
    [20, { type: 'test-start', test: 'b1' }],
    [22, startup('b1', 700)],
  ]);
  const b1 = r?.tests[1];

  it('pages without step-start: waits out the pause before a jump, then counts from it', () => {
    expect(b1 && liveStop(b1, T0 + 23_000)).toEqual({ index: 1, phase: 'waiting', elapsedMs: 0 });
    expect(b1 && liveStop(b1, T0 + 26_000)).toEqual({ index: 1, phase: 'measuring', elapsedMs: 1500 });
  });

  it("counts from the phone's step-start; before it, loading or about to jump, no clock", () => {
    const at = (sec: number, e: LabEvent): [number, LabEvent] => [sec, e];
    const events = [
      at(0, plan),
      at(30, { type: 'test-start', test: 'a1' }),
      // The page's timer started 0.5 s before its beacon landed at 34 s.
      at(34, { type: 'step-start', test: 'a1', step: 'load', agoMs: 500 }),
      at(40, startup('a1', 6500)),
      at(43, { type: 'step-start', test: 'a1', step: 'jump', jump: 1 }),
    ];
    const upTo = (sec: number) => fold(events.filter(([s]) => s <= sec))?.tests[0];
    const live = (sec: number, nowSec: number) => {
      const t = upTo(sec);
      return t && liveStop(t, T0 + nowSec * 1000);
    };
    expect(live(33, 33)).toEqual({ index: 0, phase: 'loading', elapsedMs: 0 });
    expect(live(34, 36)).toEqual({ index: 0, phase: 'measuring', elapsedMs: 2500 });
    expect(live(40, 42)).toEqual({ index: 1, phase: 'waiting', elapsedMs: 0 });
    expect(live(43, 44)).toEqual({ index: 1, phase: 'measuring', elapsedMs: 1000 });
  });

  it('estimates the rest from the median test so far', () => {
    // b1 has 15 s of its 20 s left; a2 takes 20 s.
    expect(r && eta(r, T0 + 25_000)).toEqual({ finishAt: T0 + 60_000, leftMs: 35_000 });
  });
});
