// Our rules for the run page's spec (ui/run-spec.ts), checked over generated rounds: whatever a round looks like,
// each test is listed once, in its own variant's column and in run order, and the page says each fact once.
// Not tested: what json-render or Recharts draw from the spec.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { pageLabel } from './arms.ts';
import { type LabEvent, readStored } from './events.ts';
import { type RoundState, reduce } from './round.ts';
import { diag5 } from './run-diag5.fixture.ts';
import { connectingPage, noRoundPage, runPage } from './run-spec.ts';
import { variantNames } from './variant-names.ts';
import { parseSpec, propOf, type ScreenSpec } from './view-spec.ts';

type Timed = LabEvent & { at: string };
const PAGES = [
  'sws/index.html?seg=2',
  'sws/index.html?seg=2&exact=1',
  'sws/index.html?seg=2&exact=1&tail=exact',
  'sws/index.html?seg=2&index=early',
];
const T0 = Date.parse('2026-12-02T22:00:00Z');
const at = (n: number) => new Date(T0 + n * 1000).toISOString();

// A round as the runner produces it: tests alternate between the variants and run one after another; the first
// `finished` are over, the next one runs having reported `reported` jumps, the rest wait.
const round = fc
  .record({
    pages: fc.array(fc.constantFrom(...PAGES), { minLength: 1, maxLength: 10 }),
    finished: fc.nat(12),
    reported: fc.nat(5),
    ms: fc.array(fc.option(fc.integer({ min: 1, max: 9000 }), { nil: null }), { minLength: 12, maxLength: 12 }),
    failures: fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
  })
  .map(({ pages, finished, reported, ms, failures }) => {
    const tests = pages.map((page, i) => ({ test: `t${i + 1}`, page, label: pageLabel(page) }));
    const targets = [777, 1553, 444];
    const events: Timed[] = [{ type: 'plan', round: 'r1', label: 'Wi-Fi round', tests, at: at(0) }];
    let clock = 1;
    tests.forEach(({ test }, i) => {
      if (i > finished) return;
      const over = i < finished;
      events.push({ type: 'test-start', test, at: at(clock++) });
      events.push({
        type: 'startup',
        test,
        arm: 'x',
        firstFrameMs: ms[i] ?? null,
        clock: 'presented',
        duration: 1800,
        jumps: targets,
        at: at(clock++),
      });
      const made = over ? targets.length : Math.min(reported, targets.length);
      targets.slice(0, made).forEach((to, k) => {
        const jump = ms[(i + k + 1) % ms.length] ?? null;
        events.push({
          type: 'jump',
          test,
          arm: 'x',
          to,
          ms: jump,
          advanceMs: jump,
          landed: to,
          stalled: false,
          clock: 'presented',
          wasPaused: false,
          dropped: 0,
          at: at(clock++),
        });
      });
      if (over)
        events.push(
          failures[i]
            ? { type: 'test-failed', test, reason: 'No result', at: at(clock++) }
            : { type: 'test-done', test, at: at(clock++) },
        );
    });
    return { events, now: T0 + clock * 1000 };
  });

const fold = (events: Timed[]): RoundState => {
  let r: RoundState | null = null;
  for (const e of events) r = reduce(r, e);
  if (!r) throw new Error('no plan');
  return r;
};

// The spec read back as a tree: each column's title and its test rows, in order.
const kids = (spec: ScreenSpec, id: string): string[] => spec.elements[id]?.children ?? [];
const columns = (spec: ScreenSpec) =>
  kids(spec, 'cols').map((col) => ({
    title: propOf(spec, col, 'title') as string,
    tests: kids(spec, kids(spec, col).find((c) => spec.elements[c]?.type === 'List') ?? ''),
  }));
const strings = (spec: ScreenSpec): [id: string, text: string][] =>
  Object.entries(spec.elements).flatMap(([id, el]) =>
    Object.values(el.props as Record<string, unknown>).flatMap((v) =>
      typeof v === 'string' ? [[id, v] as [string, string]] : [],
    ),
  );

describe('runPage', () => {
  it('is a spec the catalog accepts', () => {
    fc.assert(
      fc.property(round, ({ events, now }) => {
        const r = parseSpec(JSON.stringify(runPage(fold(events), now)));
        expect(r.ok, r.ok ? '' : r.why).toBe(true);
      }),
    );
  });

  it('lists every test once, under its own variant, in run order', () => {
    fc.assert(
      fc.property(round, ({ events, now }) => {
        const r = fold(events);
        const spec = runPage(r, now);
        const { names } = variantNames([...new Set(r.tests.map((t) => pageLabel(t.page)))]);
        const cols = columns(spec);
        expect(cols.flatMap((c) => c.tests).sort()).toEqual(r.tests.map((t) => t.test).sort());
        for (const col of cols) {
          const mine = r.tests.filter((t) => names.get(pageLabel(t.page)) === col.title).map((t) => t.test);
          expect(col.tests).toEqual(mine);
          const numbers = col.tests.map((id) => Number(/\d+/.exec(propOf(spec, id, 'label') as string)?.[0]));
          expect(numbers).toEqual(mine.map((id) => r.tests.findIndex((t) => t.test === id) + 1));
        }
      }),
    );
  });

  it('counts, per variant, the runs the column lists as over', () => {
    fc.assert(
      fc.property(round, ({ events, now }) => {
        const spec = runPage(fold(events), now);
        const rows = propOf(spec, 'table', 'rows') as (string | number)[][];
        const cols = columns(spec);
        expect(rows.map((row) => row[0])).toEqual(cols.map((c) => c.title));
        cols.forEach((col, i) => {
          const over = col.tests.filter((id) => ['done', 'failed'].includes(propOf(spec, id, 'state') as string));
          expect(rows[i]?.[1]).toBe(over.length);
        });
      }),
    );
  });

  it('says each fact once: what the variants share only in the header, a name only as a title and a table row', () => {
    fc.assert(
      fc.property(round, ({ events, now }) => {
        const r = fold(events);
        const spec = runPage(r, now);
        const labels = [...new Set(r.tests.map((t) => pageLabel(t.page)))];
        const { shared, names } = variantNames(labels);
        const text = strings(spec);
        for (const part of shared) {
          const found = text.filter(([, t]) => t.includes(part)).map(([id]) => id);
          expect(found).toEqual(['shared']);
        }
        for (const name of names.values()) {
          for (const [id, t] of text) if (spec.elements[id]?.type === 'ListItem') expect(t).not.toContain(name);
        }
        // A test's own row says its number once.
        const labelsOfTests = r.tests.map((t) => propOf(spec, t.test, 'label'));
        expect(new Set(labelsOfTests).size).toBe(labelsOfTests.length);
      }),
    );
  });

  it('marks exactly the running test while a round runs, and none once it is over', () => {
    fc.assert(
      fc.property(round, ({ events, now }) => {
        const r = fold(events);
        const spec = runPage(r, now);
        const marked = r.tests.filter((t) => propOf(spec, t.test, 'state') === 'running').map((t) => t.test);
        expect(marked).toEqual(r.tests.filter((t) => t.status === 'running').map((t) => t.test));
        if (r.tests.every((t) => t.status === 'done' || t.status === 'failed')) expect(marked).toEqual([]);
        else if (r.tests.some((t) => t.status === 'running')) expect(marked).toHaveLength(1);
      }),
    );
  });

  it('follows diag5 event by event: one running test from its start to its end', () => {
    let r: RoundState | null = null;
    for (const e of readStored(diag5)) {
      r = reduce(r, e);
      if (!r) continue;
      const spec = runPage(r, Date.parse(e.at));
      const running = r.tests.filter((t) => propOf(spec, t.test, 'state') === 'running').length;
      expect(running).toBe(r.tests.filter((t) => t.status === 'running').length);
      expect(running).toBeLessThanOrEqual(1);
      if (e.type === 'test-start') expect(running).toBe(1);
      expect(parseSpec(JSON.stringify(spec)).ok).toBe(true);
    }
  });
});

describe('the other states of the page', () => {
  it('are specs the catalog accepts', () => {
    for (const spec of [noRoundPage(null), noRoundPage({ label: 'Wi-Fi' }), connectingPage()])
      expect(parseSpec(JSON.stringify(spec)).ok).toBe(true);
  });
});
