// Our rules for the run page's spec (ui/run-spec.ts), checked over generated rounds: whatever a round looks like,
// each test is listed once, in its own variant's column and in run order, and the page says each fact once.
// Not tested: what json-render or Recharts draw from the spec.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { pageArm, pageLabel } from './arms.ts';
import { type LabEvent, readStored } from './events.ts';
import { type RoundState, reduce, stops } from './round.ts';
import { diag5 } from './run-diag5.fixture.ts';
import { connectingPage, noRoundPage, runPage } from './run-spec.ts';
import { labelsVariants, variantNames } from './variant-names.ts';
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
    tests.forEach(({ test, page }, i) => {
      if (i > finished) return;
      // A test reports the arm its page runs, as the test page does.
      const arm = pageArm(page);
      const over = i < finished;
      events.push({ type: 'test-start', test, at: at(clock++) });
      events.push({
        type: 'startup',
        test,
        arm,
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
          arm,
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

// The spec read back: each column's title and its table (header, rows).
const kids = (spec: ScreenSpec, id: string): string[] => spec.elements[id]?.children ?? [];
type Cell = string | number | { measuring: true };
const columns = (spec: ScreenSpec) =>
  kids(spec, 'cols').map((col) => {
    const table = kids(spec, col).find((c) => spec.elements[c]?.type === 'Table') ?? '';
    return {
      title: propOf(spec, col, 'title') as string | null,
      header: propOf(spec, table, 'columns') as string[],
      rows: propOf(spec, table, 'rows') as Cell[][],
    };
  });
const strings = (spec: ScreenSpec): [id: string, text: string][] =>
  Object.entries(spec.elements).flatMap(([id, el]) => {
    const p = el.props as Record<string, unknown>;
    const cells = el.type === 'Table' ? (p['rows'] as Cell[][]).flat().concat(p['columns'] as string[]) : [];
    return [...Object.values(p), ...cells].flatMap((v) => (typeof v === 'string' ? [[id, v] as [string, string]] : []));
  });
const testNumber = (row: Cell[]) => Number(/\d+/.exec(String(row[0]))?.[0]);
const nameOf = (r: RoundState, test: string, names: Map<string, string>) =>
  names.get(pageLabel(r.tests.find((t) => t.test === test)?.page ?? ''));

describe('runPage', () => {
  it('is a spec the catalog accepts', () => {
    fc.assert(
      fc.property(round, ({ events, now }) => {
        const r = parseSpec(JSON.stringify(runPage(fold(events), now)));
        expect(r.ok, r.ok ? '' : r.why).toBe(true);
      }),
    );
  });

  it("gives each test one row, in its own variant's table, in run order", () => {
    fc.assert(
      fc.property(round, ({ events, now }) => {
        const r = fold(events);
        const spec = runPage(r, now);
        const labels = [...new Set(r.tests.map((t) => pageLabel(t.page)))];
        const { names } = variantNames(labels);
        const cols = columns(spec);
        expect(cols).toHaveLength(labels.length);
        expect(cols.flatMap((c) => c.rows.map(testNumber)).sort((a, b) => a - b)).toEqual(r.tests.map((_, i) => i + 1));
        cols.forEach((col, i) => {
          const mine = r.tests.flatMap((t, n) => (pageLabel(t.page) === labels[i] ? [n + 1] : []));
          expect(col.rows.map(testNumber)).toEqual(mine);
          expect(col.title).toBe(labelsVariants(labels.length) ? names.get(labels[i] ?? '') : null);
        });
      }),
    );
  });

  it('states the jump targets once per table, in its header, never in a cell', () => {
    fc.assert(
      fc.property(round, ({ events, now }) => {
        const spec = runPage(fold(events), now);
        for (const col of columns(spec)) {
          expect(col.header.slice(0, 2)).toEqual(['Test', 'First picture (ms)']);
          expect(col.header.length).toBeGreaterThan(2);
          expect(col.rows.map((row) => row.length)).toEqual(col.rows.map(() => col.header.length));
          const words = col.rows.flatMap((row) => row.slice(1).filter((c) => typeof c === 'string'));
          expect(words.filter((w) => /\d:\d\d/.test(String(w)))).toEqual([]);
        }
      }),
    );
  });

  it('counts, per variant, the runs its table lists as over', () => {
    fc.assert(
      fc.property(round, ({ events, now }) => {
        const r = fold(events);
        const spec = runPage(r, now);
        const summary = propOf(spec, 'table', 'rows') as (string | number)[][];
        const named = labelsVariants(columns(spec).length);
        const { names } = variantNames([...new Set(r.tests.map((t) => pageLabel(t.page)))]);
        columns(spec).forEach((col, i) => {
          const done = col.rows.filter((row) => {
            const t = r.tests[testNumber(row) - 1];
            return t?.status === 'done' || t?.status === 'failed';
          });
          expect(summary[i]?.[named ? 1 : 0]).toBe(done.length);
          if (named) expect(summary[i]?.[0]).toBe(col.title);
        });
        void names;
      }),
    );
  });

  it('says each fact once: shared parts only in the header, a variant named once as a title and once in the summary', () => {
    fc.assert(
      fc.property(round, ({ events, now }) => {
        const r = fold(events);
        const spec = runPage(r, now);
        const labels = [...new Set(r.tests.map((t) => pageLabel(t.page)))];
        const { shared, names } = variantNames(labels);
        const text = strings(spec);
        // With one variant the header names it; with several it says what they share.
        const header = labelsVariants(labels.length) ? shared : labels;
        for (const part of header) {
          const found = text.filter(([, t]) => t.includes(part)).map(([id]) => id);
          expect(found).toEqual(['shared']);
        }
        if (labelsVariants(labels.length)) {
          for (const name of names.values()) {
            const found = text.filter(([, t]) => t === name).map(([id]) => id);
            expect(found).toHaveLength(2);
          }
        }
        const rowLabels = columns(spec).flatMap((c) => c.rows.map((row) => row[0]));
        expect(new Set(rowLabels).size).toBe(rowLabels.length);
        void nameOf;
      }),
    );
  });

  it("marks one cell while a test runs, in that test's row, and none once the round is over", () => {
    fc.assert(
      fc.property(round, ({ events, now }) => {
        const r = fold(events);
        const rows = columns(runPage(r, now)).flatMap((c) => c.rows);
        const marked = rows.filter((row) => row.some((c) => typeof c === 'object')).map(testNumber);
        expect(rows.flat().filter((c) => typeof c === 'object')).toHaveLength(marked.length);
        // A running test that has reported every stop is about to end and has nothing left to mark.
        const running = r.tests.flatMap((t, i) =>
          t.status === 'running' && stops(t).some((x) => !x.made) ? [i + 1] : [],
        );
        expect(marked).toEqual(running);
      }),
    );
  });

  it('follows diag5 event by event: one marked test from its start to its end', () => {
    let r: RoundState | null = null;
    for (const e of readStored(diag5)) {
      r = reduce(r, e);
      if (!r) continue;
      const spec = runPage(r, Date.parse(e.at));
      const marked = columns(spec).flatMap((c) => c.rows.filter((row) => row.some((x) => typeof x === 'object')));
      expect(marked.length).toBe(r.tests.filter((t) => t.status === 'running' && stops(t).some((x) => !x.made)).length);
      expect(marked.length).toBeLessThanOrEqual(1);
      if (e.type === 'test-start') expect(marked).toHaveLength(1);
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
