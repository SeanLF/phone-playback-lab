// The round as a metro line: one station per test, top to bottom in run order, with its results in
// aligned columns. The open station (the running test, or one picked) shows its stops (startup,
// then each jump) as small stops on the same line, below it and before the next station. Columns
// hang off the right edge, so they line up at any width.
import { svg, type TemplateResult } from 'lit-html';
import { pageLabel } from './arms.ts';
import { fmtClock, fmtMs } from './format.ts';
import { finished, type RoundState, type Stop, stops, summary, type TestState, type TestSummary } from './round.ts';
import { type LiveStop, liveStop } from './standings.ts';

const ROW = { head: 4, station: 46, stop: 30 };
const LINE_X = 20;
const TEXT_X = 66;
const DOT = { station: 7, stop: 4 } as const;
// Right edge of each column, from the card's right edge.
const COL = { first: 186, jump: 96, failed: 16 } as const;
type Col = keyof typeof COL;

export const stopName = (s: Stop, i: number): string =>
  s.kind === 'startup' ? 'First picture' : `Jump ${i} to ${fmtClock(s.to ?? 0)}`;

const shortWhy = (why: string | null): string =>
  why === 'no picture' ? 'No frame seen' : why?.startsWith('stalled') ? 'Stalled' : 'Failed';

const cell = (col: Col, y: number, text: string, cls = '') =>
  svg`<text class=${`num c-${col} ${cls}`} x="100%" dx=${-COL[col]} y=${y}>${text}</text>`;

const liveText = (l: LiveStop) =>
  l.phase === 'loading' ? 'Loading the test page' : l.phase === 'waiting' ? 'About to jump' : 'Measuring';

// A station's second line, only when it says something the columns can't.
function stationSub(t: TestState, live: LiveStop | null, open: boolean): TemplateResult | string {
  if (t.status === 'failed' && t.reason) return svg`<tspan class="bad">${t.reason}</tspan>`;
  if (!live || open) return '';
  return svg`${live.index ? `Jump ${live.index} of ${stops(t).length - 1}` : 'Starting'} · ${liveText(live)}`;
}

// A finished test whose slowest jump is over twice its typical one names it under the typical value.
const slowNote = (t: TestState, s: TestSummary) =>
  finished(t) && s.slowestJump !== null && s.typicalJump !== null && s.slowestJump > 2 * s.typicalJump
    ? `slowest ${fmtMs(s.slowestJump)}`
    : '';

// `shown` is the name after ui/label-fit.ts has shortened it to fit its row; `names` maps a variant's full
// label to its short name (ui/variant-names.ts), and the full label stays in the <title>.
function station(
  t: TestState,
  index: number,
  y: number,
  live: LiveStop | null,
  open: boolean,
  shown: ReadonlyMap<string, string>,
  names: ReadonlyMap<string, string>,
): TemplateResult {
  const s = summary(t);
  const sub = stationSub(t, live, open);
  const slow = slowNote(t, s);
  const nameY = sub || slow ? y - 3 : y + 5;
  const full = pageLabel(t.page);
  const name = `Test ${index + 1} · ${names.get(full) ?? full}`;
  const first = open ? '' : fmtMs(s.firstPicture).replace('–', '');
  return svg`<g class="station ${t.status}" data-id=${t.test} tabindex="0" role="listitem"
      aria-label=${`${name}. ${t.status}.${first ? ` First picture ${first}.` : ''} Typical jump ${fmtMs(s.typicalJump)}, ${s.failed} failed.`}>
    <rect class="hit" x="0" y=${y - ROW.station / 2} width="100%" height=${ROW.station}></rect>
    ${t.status === 'running' ? svg`<circle class="active-ring" cx=${LINE_X} cy=${y} r="11"></circle>` : ''}
    <circle class="dot" cx=${LINE_X} cy=${y} r=${DOT.station}></circle>
    <text class="name" x=${TEXT_X} y=${nameY} data-full=${name}><title>${`Test ${index + 1} · ${full}`}</title>${shown.get(t.test) ?? name}</text>
    ${sub ? svg`<text class="sub" x=${TEXT_X} y=${y + 13}>${sub}</text>` : ''}
    ${cell('first', nameY, first)}
    ${cell('jump', nameY, s.typicalJump === null ? '' : fmtMs(s.typicalJump))}
    ${cell('jump', y + 13, slow, 'slow')}
    ${cell('failed', nameY, s.failed ? `${s.failed} failed` : '', 'bad')}
  </g>`;
}

function stopState(s: Stop, now: LiveStop | null): { state: string; value: string } {
  if (s.failed) return { state: 'failed', value: shortWhy(s.why) };
  if (s.made) return { state: 'made', value: fmtMs(s.ms) };
  return now ? { state: 'next', value: liveText(now) } : { state: 'pending', value: '' };
}

function stopRow(t: TestState, s: Stop, i: number, y: number, live: LiveStop | null): TemplateResult {
  const now = live?.index === i ? live : null;
  const { state, value } = stopState(s, now);
  const col: Col = s.kind === 'startup' ? 'first' : 'jump';
  return svg`<g class="stop ${state}" data-id=${`${t.test}#${i}`} tabindex="0" role="listitem"
      aria-label=${`${stopName(s, i)}: ${value || 'waiting'}`}>
    <rect class="hit" x="0" y=${y - ROW.stop / 2} width="100%" height=${ROW.stop}></rect>
    ${now?.phase === 'measuring' ? svg`<circle class="pulse" cx=${LINE_X} cy=${y} r=${DOT.stop}></circle>` : ''}
    <circle class="dot" cx=${LINE_X} cy=${y} r=${DOT.stop}></circle>
    <text class="stop-name" x=${TEXT_X} y=${y + 4}>${stopName(s, i)}</text>
    ${cell(col, y + 4, value, `stop-val ${{ failed: 'bad', next: 'live' }[state] ?? ''}`)}
  </g>`;
}

// A track segment, and how far its fill should be (ui/line-fill.ts animates it; see ui/fill.ts):
// on: reached; off: not yet; hold: waiting at the platform before a jump; creep: the stop it leads
// to is being measured since `since` (epoch ms); stopped: a reported failure or the first missing
// step in a failed test. `at` is when the step was reached (epoch ms), so a replayed history
// fills at once instead of animating.
type FillState = 'on' | 'off' | 'hold' | 'creep' | 'stopped';
interface Link {
  d: string;
  id: string;
  state: FillState;
  since?: number;
  at?: number | undefined;
  // A whole segment from rest (a test starting) settles slower than a jump arriving.
  depart?: boolean;
  // Radii of the dots it runs between, before their stroke is added in ui/line-fill.ts.
  ends: readonly [number, number];
}

const stamp = (at: string | null) => (at ? Date.parse(at) : undefined);

function stopFill(
  t: TestState,
  all: Stop[],
  i: number,
  live: LiveStop | null,
  now: number,
): Omit<Link, 'd' | 'id' | 'ends'> {
  const s = all[i];
  if (s?.made) return s.failed ? { state: 'stopped' } : { state: 'on', at: stamp(s.at) };
  if (live?.index === i)
    return live.phase === 'measuring' ? { state: 'creep', since: Math.round(now - live.elapsedMs) } : { state: 'hold' };
  if (t.status === 'failed' && all.findIndex((s) => !s.made) === i) return { state: 'stopped' };
  return { state: 'off' };
}

const track = (k: Link) =>
  svg`<path class="link" d=${k.d}></path><path class=${`fill ${k.state}`} d=${k.d} data-ends=${k.ends.join(' ')}
    data-link=${k.id} data-state=${k.state} data-since=${k.since ?? ''} data-at=${k.at ?? ''} data-depart=${k.depart ? '1' : ''}></path>`;

const straight = (y0: number, y1: number) => `M${LINE_X},${y0}V${y1}`;

// The line, its stations and the open station's stops, at the given time (for the live stop).
export function metro(
  r: RoundState,
  open: string | null,
  now: number,
  shown: ReadonlyMap<string, string> = new Map(),
  names: ReadonlyMap<string, string> = new Map(),
): TemplateResult {
  const marks: TemplateResult[] = [];
  const links: Link[] = [];
  let y = ROW.head;
  // The last dot drawn, where the next segment of the line starts.
  let prev: { y: number; r: number } | null = null;
  r.tests.forEach((t, index) => {
    const sy = y + ROW.station / 2;
    const into =
      t.status === 'waiting'
        ? ({ state: 'off' } as const)
        : ({ state: 'on', at: stamp(t.startedAt), depart: true } as const);
    if (prev) links.push({ d: straight(prev.y, sy), id: `${t.test}>`, ends: [prev.r, DOT.station], ...into });
    const live = liveStop(t, now);
    marks.push(station(t, index, sy, live, t.test === open, shown, names));
    y += ROW.station;
    prev = { y: sy, r: DOT.station };
    if (t.test !== open) return;
    const all = stops(t);
    all.forEach((s, i) => {
      const py = y + ROW.stop / 2;
      const from = prev ?? { y: sy, r: DOT.station };
      links.push({
        d: straight(from.y, py),
        id: `${t.test}#${i}`,
        ends: [from.r, DOT.stop],
        ...stopFill(t, all, i, live, now),
      });
      marks.push(stopRow(t, s, i, py, live));
      prev = { y: py, r: DOT.stop };
      y += ROW.stop;
    });
  });
  const height = y + 12;
  return svg`<svg class="metro" width="100%" height=${height} role="list" aria-label="Tests in run order">
    ${links.map(track)}
    ${marks}
  </svg>`;
}
