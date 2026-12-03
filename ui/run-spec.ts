// The Mac's live run page as data: a pure function from a round (and the clock) to a json-render spec
// (ui/view-spec.ts), drawn by ui/view-registry.tsx. Each variant is one column of its own tests, so tests that
// alternate in the run sit side by side as results come in. Pure: no DOM, no React.
import { pageLabel } from './arms.ts';
import { fmtClock } from './format.ts';
import { poseLine, roundMood } from './mood.ts';
import { finished, progress, type RoundState, type Stop, stops, type TestState } from './round.ts';
import { eta, liveStop, standings, type VariantStanding } from './standings.ts';
import { labelsVariants, sharedLine, variantNames } from './variant-names.ts';
import type { ScreenSpec } from './view-spec.ts';

type Elements = ScreenSpec['elements'];
type Element = Elements[string];

const compareHref = (data?: string) => (data ? `/compare/?data=${encodeURIComponent(data)}` : '/compare/');

const timeLeft = (ms: number | null): string => {
  if (ms === null) return '';
  return ms < 60_000
    ? `About ${Math.max(1, Math.round(ms / 1000))} s left`
    : `About ${Math.round(ms / 60_000)} min left`;
};

// Parts are added by id, so a live update keeps each part's id (and so its place on the page) from one spec to the next.
class Builder {
  readonly elements: Elements = {};
  add(id: string, el: Element): string {
    this.elements[id] = el;
    return id;
  }
}
const stack = (
  children: string[],
  direction: 'vertical' | 'horizontal' = 'vertical',
  align = 'stretch',
  gap: 'sm' | 'md' = 'md',
): Element => ({ type: 'Stack', props: { direction, gap, align }, children }) as Element;
const text = (t: string, tone: 'plain' | 'muted' = 'plain'): Element =>
  ({ type: 'Text', props: { text: t, tone }, children: [] }) as Element;
const link = (t: string, href: string): Element => ({ type: 'Link', props: { text: t, href }, children: [] });

type Cell = number | string | { measuring: true };

// One expected stop as a table cell: its time, why it has none, the marker while it is measured, or empty.
function cellOf(s: Stop, live: boolean): Cell {
  if (s.made && !s.failed) return Math.round(s.ms ?? 0);
  if (s.made) return s.why?.startsWith('stalled') ? 'Stalled' : 'No picture';
  if (s.failed) return 'Not reported';
  return live ? { measuring: true } : '';
}

// A test's row: its number, its first picture, then one cell per jump (the targets are the table's headers).
// The marker sits in the stop being measured; a running test with every stop reported (about to end) has none.
function testRow(t: TestState, number: number, now: number, jumps: number): Cell[] {
  const all = stops(t);
  const at = liveStop(t, now)?.index ?? -1;
  const cells = all.map((s, i) => cellOf(s, i === at));
  // Every row is as wide as the header: a test that expects fewer jumps leaves its last cells empty.
  while (cells.length < jumps + 1) cells.push('');
  return [String(number), ...cells.slice(0, jumps + 1)];
}

// The jump targets, once per table: those of a test that has reported its own (they match across a variant's
// tests); until one has, the default jumps every test is assumed to make.
const targetsOf = (tests: TestState[]): number[] => {
  const t = tests.find((x) => x.startup) ?? tests[0];
  return (t ? stops(t) : []).flatMap((s) => (s.kind === 'jump' ? [s.to ?? 0] : []));
};

function variantTable(tests: TestState[], numbers: ReadonlyMap<string, number>, now: number, caption: string): Element {
  const targets = targetsOf(tests);
  return {
    type: 'Table',
    props: {
      caption,
      columns: ['Test', 'First picture (ms)', ...targets.map((to) => fmtClock(to))],
      numeric: [1, ...targets.map((_, i) => i + 2)],
      rows: tests.map((t) => testRow(t, numbers.get(t.test) ?? 0, now, targets.length)),
    },
    children: [],
  } as Element;
}

// The axis end shared by every chart, so the variants' dots sit on one scale.
const axisEnd = (vs: VariantStanding[]): number => {
  const top = Math.max(0, ...vs.flatMap((v) => v.jumps.map((j) => j.ms)));
  return Math.max(400, Math.ceil(top / 200) * 200);
};

const cell = (n: number | null): number | string => n ?? '–';

function summaryTable(vs: VariantStanding[], names: ReadonlyMap<string, string>): Element {
  // One variant is named by the header, not by a row.
  const named = labelsVariants(vs.length);
  const first = named ? 1 : 0;
  return {
    type: 'Table',
    props: {
      caption: 'Variants compared',
      columns: [
        ...(named ? ['Variant'] : []),
        'Runs',
        'First picture (ms)',
        'Typical jump (ms)',
        'Slowest jump (ms)',
        'Failed',
      ],
      numeric: [0, 1, 2, 3, 4].map((i) => i + first),
      rows: vs.map((v) => [
        ...(named ? [names.get(v.label) ?? v.label] : []),
        v.runs,
        cell(v.firstPicture === null ? null : Math.round(v.firstPicture)),
        cell(v.typicalJump === null ? null : Math.round(v.typicalJump)),
        cell(v.slowestJump === null ? null : Math.round(v.slowestJump)),
        v.measured ? v.failed : '–',
      ]),
    },
    children: [],
  } as Element;
}

function statusLine(r: RoundState, now: number): { text: string; status: 'ready' | 'testing' | 'done' | 'failed' } {
  const p = progress(r);
  const done = r.tests.filter(finished).length;
  const count = `${done} of ${p.total} ${p.total === 1 ? 'test' : 'tests'} done`;
  if (p.ended) return { text: `Round done · ${count}`, status: p.failedRuns ? 'failed' : 'done' };
  const left = timeLeft(eta(r, now).leftMs);
  const started = p.running > 0 || done > 0;
  const head = started ? poseLine.measuring : 'Ready';
  return { text: [head, count, left].filter(Boolean).join(' · '), status: started ? 'testing' : 'ready' };
}

export function runPage(r: RoundState, now: number): ScreenSpec {
  const b = new Builder();
  const vs = standings(r);
  const { shared, names } = variantNames(vs.map((v) => v.label));
  const status = statusLine(r, now);
  const { pose } = roundMood(progress(r));
  // With one variant nothing is shared between variants, so the header names the variant itself.
  const sharedText = sharedLine(labelsVariants(vs.length) ? shared : vs.map((v) => v.label));

  const title = [
    b.add('title', { type: 'Heading', props: { text: r.label, level: 'h1' }, children: [] } as Element),
    ...(sharedText ? [b.add('shared', text(sharedText, 'muted'))] : []),
    b.add('status', { type: 'Badge', props: status, children: [] } as Element),
  ];
  const head = b.add(
    'head',
    stack(
      [
        b.add('mascot', { type: 'Mascot', props: { pose, size: 'tiny' }, children: [] } as Element),
        b.add('titles', stack(title, 'vertical', 'start', 'sm')),
      ],
      'horizontal',
      'start',
    ),
  );
  const summary = b.add('summary', {
    type: 'Card',
    props: { title: null },
    children: [b.add('table', summaryTable(vs, names))],
  } as Element);

  const end = axisEnd(vs);
  const numbers = new Map(r.tests.map((t, i) => [t.test, i + 1]));
  const named = labelsVariants(vs.length);
  const columns = vs.map((v, i) => {
    const tests = r.tests.filter((t) => pageLabel(t.page) === v.label);
    const chart = b.add(`col${i}.chart`, {
      type: 'Chart',
      props: {
        caption: 'Jump times',
        unit: 'ms',
        values: v.jumps.map((j) => Math.round(j.ms)),
        median: v.typicalJump === null ? null : Math.round(v.typicalJump),
        max: end,
      },
      children: [],
    } as Element);
    const table = b.add(
      `col${i}.table`,
      variantTable(tests, numbers, now, `Tests${named ? ` of ${names.get(v.label) ?? v.label}` : ''}`),
    );
    // A failed test's cause, once, under its table.
    const why = tests.flatMap((t) =>
      t.status === 'failed' && t.reason
        ? [b.add(`${t.test}.why`, text(`Test ${numbers.get(t.test)}: ${t.reason}`, 'muted'))]
        : [],
    );
    return b.add(`col${i}`, {
      type: 'Card',
      props: { title: named ? (names.get(v.label) ?? v.label) : null },
      children: [chart, table, ...why],
    } as Element);
  });
  const cols = b.add('cols', { type: 'Columns', props: { min: 'md' }, children: columns } as Element);
  const legend = b.add('legend', text('Dots in the charts are jump times; the line is the median.', 'muted'));

  const links = b.add(
    'links',
    stack(
      [
        ...(progress(r).ended ? [b.add('compare', link('Compare the results', compareHref(r.round)))] : []),
        b.add('results', link('Every round', '/results/')),
      ],
      'horizontal',
    ),
  );
  b.add('root', stack([head, summary, legend, cols, links]));
  return { root: 'root', elements: b.elements };
}

// No round on the server: the panda and how to start one.
export function noRoundPage(last: { label: string } | null): ScreenSpec {
  const b = new Builder();
  const { pose } = roundMood(null);
  const kids = [
    b.add('mascot', { type: 'Mascot', props: { pose, size: 'large' }, children: [] } as Element),
    b.add('title', { type: 'Heading', props: { text: poseLine[pose], level: 'h1' }, children: [] } as Element),
    b.add('how', text('Start one with node tools/run.ts.', 'muted')),
    ...(last ? [b.add('last', link(`Last results: ${last.label}`, compareHref()))] : []),
    b.add('results', link('Every round', '/results/')),
  ];
  b.add('root', stack(kids, 'vertical', 'center'));
  return { root: 'root', elements: b.elements };
}

export function connectingPage(): ScreenSpec {
  const b = new Builder();
  b.add('root', text('Connecting to the lab…', 'muted'));
  return { root: 'root', elements: b.elements };
}
