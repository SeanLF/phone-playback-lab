import { describe, expect, it } from 'vitest';
import { type LabEvent, parseEvent, readStored, type Stored } from '../ui/events.ts';
import { rowsFromEvents, summarize } from './results.ts';

// Events as the server stores them, one second apart.
const stored = (events: LabEvent[]): Stored[] =>
  events.map((e, i) => ({ ...e, at: `2026-12-02T18:00:${String(i).padStart(2, '0')}.000Z` }));
const plan = (...tests: string[]): LabEvent => ({
  type: 'plan',
  round: 'r1',
  label: 'Round',
  tests: tests.map((test) => ({ test, page: `psvm/index.html?arm=${test}`, label: test })),
});
const startup = (test: string, arm: string, firstFrameMs: number | null, jumps: number[]): LabEvent => ({
  type: 'startup',
  test,
  arm,
  firstFrameMs,
  clock: 'presented',
  duration: 2218.7,
  jumps,
});
const jump = (test: string, arm: string, to: number, ms: number | null, advanceMs: number | null): LabEvent => ({
  type: 'jump',
  test,
  arm,
  to,
  ms,
  advanceMs,
  landed: to,
  stalled: advanceMs === null,
  clock: 'presented',
  wasPaused: false,
  dropped: 0,
});

describe('rowsFromEvents', () => {
  it('reads startup and jump results', () => {
    const rows = rowsFromEvents(
      stored([
        plan('a1'),
        { type: 'test-start', test: 'a1' },
        startup('a1', 'sws2', 5100, [600]),
        jump('a1', 'sws2', 600, 3800, 3900),
      ]),
    );
    expect(rows).toEqual([
      { time: '18:00:02.000', arm: 'sws2', kind: 'start', to: null, ms: 5100, failed: false },
      { time: '18:00:03.000', arm: 'sws2', kind: 'seek', to: 600, ms: 3800, failed: false, why: null },
    ]);
  });

  it('counts a jump that played no frame or never resumed as failed', () => {
    const rows = rowsFromEvents(
      stored([
        plan('c'),
        startup('c', 'current', 6200, [600, 900]),
        jump('c', 'current', 600, null, null),
        jump('c', 'current', 900, 900, null),
      ]),
    );
    expect(rows.slice(1).map((r) => [r.failed, r.why])).toEqual([
      [true, 'stalled after the jump'],
      [true, 'stalled after the jump'],
    ]);
  });

  it('records jumps that never reported, with the page error as the reason', () => {
    const rows = rowsFromEvents(
      stored([
        plan('c'),
        startup('c', 'current', 6000, [600, 1200]),
        { type: 'test-failed', test: 'c', reason: 'engine TypeError: Load failed' },
      ]),
    );
    expect(rows.filter((r) => r.failed).map((r) => [r.to, r.why])).toEqual([
      [600, 'engine TypeError: Load failed'],
      [1200, 'engine TypeError: Load failed'],
    ]);
  });

  it('counts a test that never started up as failed, startup and every default jump', () => {
    const rows = rowsFromEvents(stored([plan('x'), { type: 'test-failed', test: 'x', reason: 'timed out' }]));
    expect(rows).toHaveLength(6);
    expect(rows.every((r) => r.failed && r.why === 'timed out' && r.arm === 'x')).toBe(true);
  });

  it('ignores events from tests outside the round', () => {
    const rows = rowsFromEvents(stored([plan('a'), startup('stale', 'sws2', 1, []), startup('a', 'sws2', 2, [])]));
    expect(rows.map((r) => r.ms)).toEqual([2]);
  });
});

describe('the event schema', () => {
  it('refuses arm names that are not plain identifiers', () => {
    const r = parseEvent(startup('a', '<img/src=x>', 1, []));
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/^arm:/) });
  });

  it('refuses unknown event types and drops unknown fields', () => {
    expect(parseEvent({ type: 'shout', test: 'a' }).ok).toBe(false);
    expect(parseEvent({ type: 'test-done', test: 'a', extra: 1 })).toEqual({
      ok: true,
      event: { type: 'test-done', test: 'a' },
    });
  });

  it('reads a JSONL file, skipping a torn last line', () => {
    const text = `${JSON.stringify({ type: 'test-done', test: 'a', at: 'T' })}\n{"type":"te`;
    expect(readStored(text)).toEqual([{ type: 'test-done', test: 'a', at: 'T' }]);
  });
});

describe('summarize', () => {
  it('takes medians over successful jumps only', () => {
    const rows = rowsFromEvents(
      stored([
        plan('t'),
        startup('t', 'a', 1000, [1, 2, 3]),
        jump('t', 'a', 1, 100, 1),
        jump('t', 'a', 2, 300, 1),
        jump('t', 'a', 3, null, null),
        { type: 'test-done', test: 't' },
      ]),
    );
    expect(summarize(rows)[0]).toMatchObject({
      arm: 'a',
      runs: 1,
      firstPicture: 1000,
      typicalJump: 200,
      slowestJump: 300,
      failed: 1,
      of: 4,
    });
  });
});
