// Turns a round's events into the comparison page's data. Every planned test expects a startup and
// one jump per target; whatever never reported (crash, stall past the timeout) counts as failed, with
// the test's failure reason, so failures can't vanish.
import { median } from 'simple-statistics';
import { pageArm } from '../ui/arms.ts';
import type { Row } from '../ui/data.ts';
import type { Stored } from '../ui/events.ts';
import { reduce, type Stop, stops, type TestState } from '../ui/round.ts';

const clockOf = (at: string | null): string => (at ? at.slice(11, 23) : '');

function rowsOf(t: TestState): Row[] {
  const arm = t.startup?.arm ?? pageArm(t.page);
  // A stop that never reported is dated by its test's start.
  const time = (s: Stop) => clockOf(s.at ?? t.startedAt);
  return stops(t).map((s): Row => {
    const row: Row = {
      time: time(s),
      arm,
      kind: s.kind === 'startup' ? 'start' : 'seek',
      to: s.to,
      ms: s.ms,
      failed: s.failed,
    };
    return s.kind === 'jump' || s.failed ? { ...row, why: s.why } : row;
  });
}

// Rows for the round of the last plan in these events.
export function rowsFromEvents(events: Stored[]): Row[] {
  const round = events.reduce(reduce, null);
  return round ? round.tests.flatMap(rowsOf) : [];
}

export interface Summary {
  arm: string;
  runs: number;
  firstPicture: number | null;
  typicalJump: number | null;
  // The slowest successful jump itself (as the live page and the comparison page show it).
  slowestJump: number | null;
  failed: number;
  of: number;
  why: string[];
}

export function summarize(rows: Row[]): Summary[] {
  const arms = [...new Set(rows.map((r) => r.arm))].sort();
  return arms.map((arm) => {
    const mine = rows.filter((r) => r.arm === arm);
    const starts = mine.flatMap((r) => (r.kind === 'start' && r.ms !== null ? [r.ms] : []));
    const jumps = mine
      .flatMap((r) => (r.kind === 'seek' && !r.failed && r.ms !== null ? [r.ms] : []))
      .sort((a, b) => a - b);
    const failed = mine.filter((r) => r.failed);
    return {
      arm,
      runs: mine.filter((r) => r.kind === 'start').length,
      firstPicture: starts.length ? median(starts) : null,
      typicalJump: jumps.length ? median(jumps) : null,
      slowestJump: jumps.at(-1) ?? null,
      failed: failed.length,
      of: mine.length,
      why: [...new Set(failed.map((f) => f.why ?? '?'))],
    };
  });
}
