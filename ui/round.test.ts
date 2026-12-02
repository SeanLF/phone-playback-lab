import { describe, expect, it } from 'vitest';
import type { LabEvent } from './events.ts';
import { progress, reduce, summary } from './round.ts';

const fold = (events: LabEvent[]) => events.reduce(reduce, null);
const plan: LabEvent = {
  type: 'plan',
  round: 'r',
  label: 'R',
  tests: [
    { test: 'a', page: 'a', label: 'A' },
    { test: 'b', page: 'b', label: 'B' },
  ],
};
const jump = (test: string, to: number, ms: number | null = 500): LabEvent => ({
  type: 'jump',
  test,
  arm: 'x',
  to,
  ms,
  advanceMs: ms === null ? null : 600,
  landed: to,
  stalled: ms === null,
  clock: 'presented',
  wasPaused: false,
  dropped: 0,
});

describe('progress', () => {
  it('names the running test and jump; a test done without reporting counts as failed', () => {
    const r = fold([
      plan,
      { type: 'test-start', test: 'a' },
      { type: 'test-done', test: 'a' },
      { type: 'test-start', test: 'b' },
      { type: 'startup', test: 'b', arm: 'x', firstFrameMs: 900, clock: 'presented', duration: 9, jumps: [1, 2, 3] },
      jump('b', 1),
    ]);
    expect(r && progress(r)).toMatchObject({ total: 2, test: 2, jump: 1, jumps: 3, ended: false, failedRuns: 1 });
  });

  it('ends when every test is done or failed, counting runs with a failure', () => {
    const r = fold([plan, { type: 'test-done', test: 'a' }, { type: 'test-failed', test: 'b', reason: 'timed out' }]);
    expect(r && progress(r)).toMatchObject({ ended: true, fraction: 1, failedRuns: 2 });
  });
});

describe('step-start', () => {
  it("records when each stop's timer started, on the server clock less the beacon delay", () => {
    const events: (LabEvent & { at?: string })[] = [
      { ...plan, at: '2026-12-02T18:00:00.000Z' },
      { type: 'test-start', test: 'a', at: '2026-12-02T18:00:01.000Z' },
      { type: 'step-start', test: 'a', step: 'load', agoMs: 250, at: '2026-12-02T18:00:05.000Z' },
      { type: 'step-start', test: 'a', step: 'jump', jump: 2, at: '2026-12-02T18:00:20.000Z' },
      // Without a server stamp there is nothing to place it by.
      { type: 'step-start', test: 'a', step: 'jump', jump: 3 },
    ];
    const r = events.reduce(reduce, null);
    expect(r?.tests[0]?.stepAt).toEqual({
      0: Date.parse('2026-12-02T18:00:04.750Z'),
      2: Date.parse('2026-12-02T18:00:20.000Z'),
    });
    expect(r?.tests[1]?.stepAt).toEqual({});
  });
});

describe('summary', () => {
  it("gives a test's typical and slowest successful jump", () => {
    const r = fold([
      plan,
      { type: 'test-start', test: 'a' },
      { type: 'startup', test: 'a', arm: 'x', firstFrameMs: 900, clock: 'presented', duration: 9, jumps: [1, 2, 3] },
      jump('a', 1, 400),
      jump('a', 2, 9000),
      jump('a', 3, null),
    ]);
    const t = r?.tests[0];
    expect(t && summary(t)).toMatchObject({ typicalJump: 4700, slowestJump: 9000, failed: 1 });
  });
});

describe('an interrupted test', () => {
  it('leaves the counted tests with its record kept; its retry runs at the end; its late events are ignored', () => {
    const r = fold([
      plan,
      { type: 'test-start', test: 'a' },
      jump('a', 1),
      { type: 'test-interrupted', test: 'a', reason: 'screen off', retry: 'a2' },
      jump('a', 2),
      { type: 'test-start', test: 'b' },
      { type: 'test-done', test: 'b' },
    ]);
    expect(r?.tests.map((t) => [t.test, t.status])).toEqual([
      ['b', 'done'],
      ['a2', 'waiting'],
    ]);
    expect(r?.tests[1]).toMatchObject({ page: 'a', label: 'A', jumps: [] });
    expect(r?.interrupted).toMatchObject([{ test: 'a', status: 'interrupted', reason: 'screen off' }]);
    expect(r?.interrupted[0]?.jumps).toHaveLength(1);
    expect(r && progress(r)).toMatchObject({ total: 2, ended: false });
  });

  it('is not interrupted once it has finished', () => {
    const r = fold([
      plan,
      { type: 'test-start', test: 'a' },
      { type: 'test-done', test: 'a' },
      { type: 'test-interrupted', test: 'a', reason: 'screen off', retry: 'a2' },
    ]);
    expect(r?.tests.map((t) => t.test)).toEqual(['a', 'b']);
    expect(r?.interrupted).toEqual([]);
  });
});
