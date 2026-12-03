// The Mac's live run page as data: a pure function from a round (and the clock) to a json-render spec
// (ui/view-spec.ts), drawn by ui/view-registry.tsx. Each variant is one column of its own tests, so tests that
// alternate in the run sit side by side as results come in. Pure: no DOM, no React.
import { pageLabel } from './arms.ts';
import { fmtClock, fmtMs } from './format.ts';
import { poseLine, roundMood } from './mood.ts';
import { finished, progress, type RoundState, type Stop, stops, type TestState } from './round.ts';
import { eta, liveStop, standings, type VariantStanding } from './standings.ts';
import { sharedLine, variantNames } from './variant-names.ts';
import type { ScreenSpec } from './view-spec.ts';

type Elements = ScreenSpec['elements'];
type Element = Elements[string];
type ItemState = 'done' | 'running' | 'waiting' | 'failed';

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

// Where one expected stop stands: its value and state. `live` is the running test's stop being measured.
function stopLine(s: Stop, live: 'loading' | 'waiting' | 'measuring' | null): { value: string; state: ItemState } {
  if (s.made && !s.failed) return { value: fmtMs(s.ms), state: 'done' };
  if (s.made) return { value: s.why?.startsWith('stalled') ? 'Stalled' : 'No picture', state: 'failed' };
  if (s.failed) return { value: 'Not reported', state: 'failed' };
  if (live === 'measuring') return { value: 'Measuring', state: 'running' };
  return { value: live === 'loading' ? 'Loading' : 'Waiting', state: 'waiting' };
}

const testState = (t: TestState): ItemState =>
  t.status === 'running' ? 'running' : t.status === 'failed' ? 'failed' : t.status === 'done' ? 'done' : 'waiting';

function addTest(b: Builder, t: TestState, number: number, now: number): string {
  const all = stops(t);
  const live = liveStop(t, now);
  const rows = all.map((s, i) => {
    const l = stopLine(s, live?.index === i ? live.phase : null);
    const label = s.kind === 'startup' ? 'First picture' : `Jump ${i} to ${fmtClock(s.to ?? 0)}`;
    return { label, ...l };
  });
  // The first picture is the test's own value; the jumps are its rows.
  const [first, ...jumps] = rows;
  const jumpIds = jumps.map(({ label, value, state }, i) =>
    b.add(`${t.test}.j${i + 1}`, {
      type: 'ListItem',
      props: { label, value, state, note: null },
      children: [],
    } as Element),
  );
  return b.add(t.test, {
    type: 'ListItem',
    props: {
      label: `Test ${number}`,
      value: first ? `${first.label} ${first.value}` : null,
      state: testState(t),
      note: t.status === 'failed' ? t.reason : null,
    },
    children: jumpIds,
  } as Element);
}

// The axis end shared by every chart, so the variants' dots sit on one scale.
const axisEnd = (vs: VariantStanding[]): number => {
  const top = Math.max(0, ...vs.flatMap((v) => v.jumps.map((j) => j.ms)));
  return Math.max(400, Math.ceil(top / 200) * 200);
};

const cell = (n: number | null): number | string => n ?? '–';

function summaryTable(vs: VariantStanding[], names: ReadonlyMap<string, string>): Element {
  return {
    type: 'Table',
    props: {
      caption: 'Variants compared',
      columns: ['Variant', 'Runs', 'First picture (ms)', 'Typical jump (ms)', 'Slowest jump (ms)', 'Failed'],
      rows: vs.map((v) => [
        names.get(v.label) ?? v.label,
        v.runs,
        cell(v.firstPicture === null ? null : Math.round(v.firstPicture)),
        cell(v.typicalJump === null ? null : Math.round(v.typicalJump)),
        cell(v.slowestJump),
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
  const sharedText = sharedLine(shared);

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
  const columns = vs.map((v, i) => {
    const tests = r.tests.filter((t) => pageLabel(t.page) === v.label);
    const items = tests.map((t) => addTest(b, t, numbers.get(t.test) ?? 0, now));
    const chart = b.add(`col${i}.chart`, {
      type: 'Chart',
      props: {
        caption: 'Jump times (line: median)',
        unit: 'ms',
        values: v.jumps.map((j) => Math.round(j.ms)),
        median: v.typicalJump === null ? null : Math.round(v.typicalJump),
        max: end,
      },
      children: [],
    } as Element);
    const list = b.add(`col${i}.list`, {
      type: 'List',
      props: { label: `Tests, in run order` },
      children: items,
    } as Element);
    return b.add(`col${i}`, {
      type: 'Card',
      props: { title: names.get(v.label) ?? v.label },
      children: [chart, list],
    } as Element);
  });
  const cols = b.add('cols', { type: 'Columns', props: { min: 'md' }, children: columns } as Element);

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
  b.add('root', stack([head, summary, cols, links]));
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
