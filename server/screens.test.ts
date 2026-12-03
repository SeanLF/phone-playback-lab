import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import type { LabEvent, Stored } from '../ui/events.ts';
import { RESULT_FOR_MS, SLEEP_AFTER_MS } from '../ui/mood.ts';
import { DONE_FOR_MS } from '../ui/pill.ts';
import { reduce } from '../ui/round.ts';
import { MAX_VIEW_BYTES, View } from '../ui/view.ts';
import { screenFor, screens } from './screens.ts';

const T0 = Date.parse('2026-12-02T18:00:00.000Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const at0 = (s: number) => T0 + s * 1000;
const SINCE = T0 - 60_000;
const fold = (events: [number, LabEvent][]) =>
  events.map(([s, e]): Stored => ({ ...e, at: at(s) })).reduce(reduce, null);

const plan: LabEvent = {
  type: 'plan',
  round: 'r',
  label: 'R',
  tests: ['a', 'b', 'c'].map((test) => ({ test, page: 'sws/index.html', label: '' })),
};
const start = (test: string): LabEvent => ({ type: 'test-start', test });
const startup = (test: string): LabEvent => ({
  type: 'startup',
  test,
  arm: 'sws',
  firstFrameMs: 900,
  clock: 'presented',
  duration: 9,
  jumps: [1],
});
const jump = (test: string): LabEvent => ({
  type: 'jump',
  test,
  arm: 'sws',
  to: 1,
  ms: 500,
  advanceMs: 600,
  landed: 1,
  stalled: false,
  clock: 'presented',
  wasPaused: false,
  dropped: 0,
});
const ok = (test: string): LabEvent => ({ type: 'test-done', test });
const bad = (test: string): LabEvent => ({ type: 'test-failed', test, reason: 'x' });

const screen = (pill: [string, string], pose: string, line: string, tone?: 'bad') => ({
  part: 'stack',
  children: [
    { part: 'pill', state: pill[0], text: pill[1] },
    { part: 'mascot', pose, size: 'large' },
    { part: 'text', text: line, ...(tone && { tone }) },
  ],
});

const finished = (fail: boolean) =>
  fold([
    [0, plan],
    ...['a', 'b', 'c'].flatMap((t, i): [number, LabEvent][] => [
      [1 + i * 10, start(t)],
      [2 + i * 10, startup(t)],
      ...(fail && t === 'b' ? [] : [[3 + i * 10, jump(t)] as [number, LabEvent]]),
      [4 + i * 10, fail && t === 'b' ? bad(t) : ok(t)],
    ]),
  ]);
// The last test ended at second 24.
const END = 24;

describe('screenFor', () => {
  it('is Ready with the idle panda before any round', () => {
    expect(screenFor(null, T0, SINCE)).toEqual(screen(['ready', 'Ready'], 'idle', 'Ready'));
  });

  it('says how many tests are planned before the first starts', () => {
    expect(screenFor(fold([[0, plan]]), at0(1), SINCE)).toEqual(
      screen(['testing', '3 tests planned'], 'measuring', 'Testing'),
    );
  });

  it('names the test and its jump while measuring', () => {
    const r = fold([
      [0, plan],
      [1, start('a')],
      [2, ok('a')],
      [3, start('b')],
      [4, startup('b')],
    ]);
    expect(screenFor(r, at0(5), SINCE)).toEqual(
      screen(['testing', 'Test 2 of 3 · Jump 1 of 1'], 'measuring', 'Testing'),
    );
  });

  it('counts the tests running when several run at once', () => {
    const r = fold([
      [0, plan],
      [1, start('a')],
      [2, start('b')],
    ]);
    expect(screenFor(r, at0(3), SINCE)).toEqual(screen(['testing', 'Test 2 of 3 · 2 running'], 'measuring', 'Testing'));
  });

  it('cheers when a round is done', () => {
    expect(screenFor(finished(false), at0(END + 1), SINCE)).toEqual(
      screen(['done', 'Done · 3 runs'], 'cheer', 'Round done'),
    );
  });

  it('worries when a round is done with a failure, and says how many', () => {
    expect(screenFor(finished(true), at0(END + 1), SINCE)).toEqual(
      screen(['failed', 'Done · 3 runs'], 'worried', 'Round done · 1 failed', 'bad'),
    );
  });

  it('turns the pill Ready after a minute, the panda idle after ten, asleep after thirty', () => {
    const r = finished(false);
    expect(screenFor(r, at0(END) + DONE_FOR_MS + 1, SINCE)).toEqual(screen(['ready', 'Ready'], 'cheer', 'Round done'));
    expect(screenFor(r, at0(END) + RESULT_FOR_MS + 1, SINCE)).toEqual(screen(['ready', 'Ready'], 'idle', 'Ready'));
    expect(screenFor(r, at0(END) + SLEEP_AFTER_MS + 1, SINCE)).toEqual(screen(['ready', 'Ready'], 'sleep', 'Ready'));
  });

  it('puts the panda to sleep when no round is known for thirty minutes', () => {
    expect(screenFor(null, SINCE + SLEEP_AFTER_MS + 1, SINCE)).toEqual(screen(['ready', 'Ready'], 'sleep', 'Ready'));
  });

  it('always makes a valid view, far under the cap', () => {
    for (const r of [null, fold([[0, plan]]), finished(true)]) {
      const view = screenFor(r, at0(40), SINCE);
      expect(v.safeParse(View, view).success).toBe(true);
      expect(JSON.stringify(view).length).toBeLessThan(MAX_VIEW_BYTES / 100);
    }
  });
});

describe('screens', () => {
  const stored = (e: LabEvent): Stored => ({ ...e, at: new Date().toISOString() });
  const pill = (json: string) => (JSON.parse(json) as { children: { text?: string }[] }).children[0]?.text;

  it('pushes when the screen changes, not when an event leaves it as it was', () => {
    const pushed: string[] = [];
    const s = screens((json) => pushed.push(json));
    s.observe(stored(plan));
    s.observe(stored(start('a')));
    // A step the pill's words don't show: the same screen.
    s.observe(stored({ type: 'step-start', test: 'a', step: 'load' }));
    expect(pushed.map(pill)).toEqual(['3 tests planned', 'Test 1 of 3 · Starting']);
    expect(pill(s.current())).toBe('Test 1 of 3 · Starting');
  });
});
