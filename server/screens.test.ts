import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { LabEvent, Stored } from '../ui/events.ts';
import { mood, RESULT_FOR_MS, SLEEP_AFTER_MS } from '../ui/mood.ts';
import { DONE_FOR_MS, pill as pillOfRound } from '../ui/pill.ts';
import { reduce } from '../ui/round.ts';
import { MAX_VIEW_BYTES, parseSpec, propOf } from '../ui/view-spec.ts';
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

// The pill and the panda, and nothing else.
const screen = (pill: [status: string, text: string], pose: string) => ({
  root: 'screen',
  elements: {
    screen: {
      type: 'Stack',
      props: { direction: 'vertical', gap: 'md', align: 'center' },
      children: ['pill', 'panda'],
    },
    pill: { type: 'Badge', props: { text: pill[1], status: pill[0] }, children: [] },
    panda: { type: 'Mascot', props: { pose, size: 'large' }, children: [] },
  },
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

// Arbitrary round states, built from the events a round really gets: a plan, then each test starts and
// ends done, failed, or not at all yet. A done test reports its startup with no jumps, so it measures
// clean; a failed test never reports a startup, which the pill counts as a failed measurement.
type Fate = 'waiting' | 'running' | 'done' | 'failed';
const cleanStartup = (test: string): LabEvent => ({
  type: 'startup',
  test,
  arm: 'sws',
  firstFrameMs: 900,
  clock: 'presented',
  duration: 9,
  jumps: [],
});
const testEvents = (test: string, fate: Fate, reported: boolean): LabEvent[] => {
  if (fate === 'waiting') return [];
  if (fate === 'running') return [start(test), ...(reported ? [cleanStartup(test)] : [])];
  return fate === 'done' ? [start(test), cleanStartup(test), ok(test)] : [start(test), bad(test)];
};
// The round's events in order, with whether every test has finished and how many failed (the pill's count).
const roundArb = fc
  .array(
    fc.record({
      fate: fc.constantFrom<Fate>('waiting', 'running', 'done', 'failed'),
      reported: fc.boolean(),
    }),
    { minLength: 1, maxLength: 3 },
  )
  .map((tests) => {
    const names = tests.map((_, i) => `t${i}`);
    const events: LabEvent[] = [
      {
        type: 'plan',
        round: 'r',
        label: 'R',
        tests: names.map((test) => ({ test, page: 'sws/index.html', label: '' })),
      },
      ...tests.flatMap((t, i) => testEvents(names[i] ?? '', t.fate, t.reported)),
    ];
    const ended = tests.every((t) => t.fate === 'done' || t.fate === 'failed');
    const failed = tests.filter((t) => t.fate === 'failed').length;
    return { events, ended, failed };
  });

const stateArb = fc.record({
  round: fc.option(roundArb, { nil: null }),
  // Seconds after T0, and how long before T0 the Mac started listening.
  now: fc.integer({ min: 0, max: 60 * 60 }),
  sinceAgo: fc.integer({ min: 0, max: 60 * 60 }),
});

const foldAll = (events: LabEvent[]) => fold(events.map((e, i): [number, LabEvent] => [i, e]));

describe('screenFor', () => {
  it('is Ready with the idle panda before any round', () => {
    expect(screenFor(null, T0, SINCE)).toEqual(screen(['ready', 'Ready'], 'idle'));
  });

  it('says how many tests are planned before the first starts', () => {
    expect(screenFor(fold([[0, plan]]), at0(1), SINCE)).toEqual(screen(['testing', '3 tests planned'], 'measuring'));
  });

  it('names the test and its jump while measuring', () => {
    const r = fold([
      [0, plan],
      [1, start('a')],
      [2, ok('a')],
      [3, start('b')],
      [4, startup('b')],
    ]);
    expect(screenFor(r, at0(5), SINCE)).toEqual(screen(['testing', 'Test 2 of 3 · Jump 1 of 1'], 'measuring'));
  });

  it('counts the tests running when several run at once', () => {
    const r = fold([
      [0, plan],
      [1, start('a')],
      [2, start('b')],
    ]);
    expect(screenFor(r, at0(3), SINCE)).toEqual(screen(['testing', 'Test 2 of 3 · 2 running'], 'measuring'));
  });

  it('cheers when a round is done', () => {
    expect(screenFor(finished(false), at0(END + 1), SINCE)).toEqual(screen(['done', 'Round done · 3 tests'], 'cheer'));
  });

  it('worries when a round is done with a failure, and says how many', () => {
    expect(screenFor(finished(true), at0(END + 1), SINCE)).toEqual(
      screen(['failed', 'Round done · 1 failed'], 'worried'),
    );
  });

  it('turns the pill Ready after a minute, the panda idle after ten, asleep after thirty', () => {
    const r = finished(false);
    expect(screenFor(r, at0(END) + DONE_FOR_MS + 1, SINCE)).toEqual(screen(['ready', 'Ready'], 'cheer'));
    expect(screenFor(r, at0(END) + RESULT_FOR_MS + 1, SINCE)).toEqual(screen(['ready', 'Ready'], 'idle'));
    expect(screenFor(r, at0(END) + SLEEP_AFTER_MS + 1, SINCE)).toEqual(screen(['ready', 'Ready'], 'sleep'));
  });

  it('puts the panda to sleep when no round is known for thirty minutes', () => {
    expect(screenFor(null, SINCE + SLEEP_AFTER_MS + 1, SINCE)).toEqual(screen(['ready', 'Ready'], 'sleep'));
  });

  it('always makes a spec the catalog accepts, far under the cap', () => {
    fc.assert(
      fc.property(stateArb, ({ round, now, sinceAgo }) => {
        const json = JSON.stringify(screenFor(round && foldAll(round.events), T0 + now * 1000, T0 - sinceAgo * 1000));
        expect(parseSpec(json)).toMatchObject({ ok: true });
        expect(json.length).toBeLessThan(MAX_VIEW_BYTES / 50);
      }),
    );
  });

  it('is pure: the same round and time give the same screen, and the round is left as it was', () => {
    fc.assert(
      fc.property(stateArb, ({ round, now, sinceAgo }) => {
        const folded = round && foldAll(round.events);
        const before = structuredClone(folded);
        const args = [T0 + now * 1000, T0 - sinceAgo * 1000] as const;
        expect(screenFor(folded, ...args)).toEqual(screenFor(folded, ...args));
        expect(folded).toEqual(before);
      }),
    );
  });

  it('is always a pill then a panda, with no text line, whatever the round', () => {
    fc.assert(
      fc.property(stateArb, ({ round, now, sinceAgo }) => {
        const { elements } = screenFor(round && foldAll(round.events), T0 + now * 1000, T0 - sinceAgo * 1000);
        expect(Object.keys(elements).sort()).toEqual(['panda', 'pill', 'screen']);
        expect(elements['screen']?.children).toEqual(['pill', 'panda']);
      }),
    );
  });

  it('shows the pill and the panda the round calls for', () => {
    fc.assert(
      fc.property(stateArb, ({ round, now, sinceAgo }) => {
        const folded = round && foldAll(round.events);
        const at = T0 + now * 1000;
        const since = T0 - sinceAgo * 1000;
        const spec = screenFor(folded, at, since);
        const p = folded && pillOfRound(folded, at);
        expect(propOf(spec, 'pill', 'text')).toBe(p && p.state !== 'ready' ? p.text : 'Ready');
        expect(propOf(spec, 'pill', 'status') === 'failed').toBe(p?.state === 'done' && p.failed > 0);
        expect(propOf(spec, 'panda', 'pose')).toBe(mood(folded, at, since).pose);
      }),
    );
  });

  it('says how many tests failed, in a failed pill, while the round is done', () => {
    // A round that has ended with at least one failure, read within the minute its result stays on the pill.
    const failedRound = roundArb.filter((r) => r.ended && r.failed > 0);
    fc.assert(
      fc.property(failedRound, fc.integer({ min: 0, max: DONE_FOR_MS - 1 }), ({ events, failed }, offset) => {
        const last = events.length - 1;
        const view = screenFor(foldAll(events), at0(last) + offset, SINCE);
        expect(propOf(view, 'pill', 'status')).toBe('failed');
        expect(propOf(view, 'pill', 'text')).toContain(`${failed} failed`);
      }),
    );
  });
});

describe('screens', () => {
  const stored = (e: LabEvent): Stored => ({ ...e, at: new Date().toISOString() });
  const pill = (json: string) =>
    (JSON.parse(json) as { elements: { pill: { props: { text: string } } } }).elements.pill.props.text;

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
