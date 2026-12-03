// Comparison page: each variant's measurements as a strip (one dot per run) with its median,
// plus the same numbers as a table. Data: www/data/<name>.json from tools/run.ts.
import * as Plot from '@observablehq/plot';
import { html, render } from 'lit-html';
import { median as ssMedian } from 'simple-statistics';
import { armLabel } from './arms.ts';
import type { Dataset, Row } from './data.ts';
import { $ } from './dom.ts';
import { fmtMs as fmt } from './format.ts';
import { mascotEmpty } from './mascot.ts';
import { deviceLabel } from './results-data.ts';
import { labelsVariants, sharedLine, variantNames } from './variant-names.ts';

// A run that produced a time.
type Timed = Row & { ms: number };
const timed = (r: Row): r is Timed => r.ms !== null && !r.failed;

// Each arm's short name (ui/variant-names.ts); set once the round's arms are known.
let names = new Map<string, string>();
const label = (arm: string) => names.get(armLabel(arm)) ?? armLabel(arm);
const sec = (ms: number) => ms / 1000;
const median = (xs: number[]): number | null => (xs.length ? ssMedian(xs) : null);

function strip(rows: Row[], arms: string[], title: string): Element {
  const ok = rows.filter(timed);
  const meds = arms
    .map((arm) => ({ arm: label(arm), ms: median(ok.filter((r) => r.arm === arm).map((r) => r.ms)) }))
    .filter((d) => d.ms !== null);
  const width = Math.min(760, $('main').clientWidth - 24);
  const names = arms.map((arm) => ({ arm: label(arm) }));
  const fig = Plot.plot({
    width,
    height: 64 * arms.length + 34,
    marginLeft: 8,
    marginRight: 16,
    marginTop: 8,
    style: { background: 'transparent', color: 'var(--fg)', fontSize: '12px' },
    x: { label: null, grid: true, nice: true, zero: true, tickFormat: (d: number) => `${d} s` },
    // Variant names sit above their row, so long names never clip.
    y: { axis: null, domain: arms.map(label), padding: 0.25 },
    marks: [
      ...(labelsVariants(arms.length)
        ? [
            Plot.text(names, {
              y: 'arm',
              text: 'arm',
              frameAnchor: 'left',
              textAnchor: 'start',
              dy: -19,
              fill: 'var(--fg)',
              fontSize: 13,
            }),
          ]
        : []),
      Plot.dot(ok, {
        x: (r: Timed) => sec(r.ms),
        y: (r: Row) => label(r.arm),
        r: 4.5,
        fill: 'var(--series-1)',
        fillOpacity: 0.75,
        stroke: 'var(--card)',
        strokeWidth: 1,
      }),
      Plot.tickX(meds, {
        x: (d: { ms: number }) => sec(d.ms),
        y: 'arm',
        stroke: 'var(--fg)',
        strokeWidth: 2,
        insetTop: 14,
        insetBottom: 10,
      }),
      Plot.tip(
        ok,
        Plot.pointer({
          x: (r: Timed) => sec(r.ms),
          y: (r: Row) => label(r.arm),
          title: (r: Row) =>
            `${label(r.arm)}\n${r.to !== null ? `Jump to ${Math.floor(r.to / 60)}:${String(r.to % 60).padStart(2, '0')}: ` : 'First picture: '}${fmt(r.ms)}\n${r.time}`,
        }),
      ),
    ],
  });
  fig.setAttribute('role', 'img');
  fig.setAttribute('aria-label', `${title} per variant; dots are runs, the vertical bar is the median.`);
  return fig;
}

function table(rows: Row[], arms: string[]): HTMLElement {
  const t = document.createElement('table');
  t.className = 'results compare';
  const row = (arm: string) => {
    const mine = rows.filter((r) => r.arm === arm);
    const jumps = mine.filter((r) => r.kind === 'seek');
    const okJ = jumps.filter(timed).map((r) => r.ms);
    const starts = mine
      .filter((r) => r.kind === 'start')
      .filter(timed)
      .map((r) => r.ms);
    const failed = mine.filter((r) => r.failed).length;
    return html`<tr>
      <th scope="row" title=${armLabel(arm)}>${label(arm)}</th><td>${fmt(median(starts))}</td><td>${fmt(median(okJ))}</td>
      <td>${fmt(okJ.length ? Math.max(...okJ) : null)}</td>
      <td class=${failed ? 'bad' : ''}>${failed ? `${failed} of ${mine.length}` : 'None'}</td>
    </tr>`;
  };
  // lit-html escapes every value, so names from the log can't inject markup.
  render(
    html`<caption class="sr">Medians and failures per variant</caption>
      <thead><tr><th scope="col">Variant</th><th scope="col">First picture</th><th scope="col">Typical jump</th>
        <th scope="col">Slowest jump</th><th scope="col">Failed</th></tr></thead>
      <tbody>${arms.map(row)}</tbody>`,
    t,
  );
  return t;
}

async function main() {
  const requested = new URLSearchParams(location.search).get('data');
  const name = requested || 'latest';
  const response = await fetch(`/data/${encodeURIComponent(name)}.json`, { cache: 'no-store' });
  const out = $('#charts');
  if (response.status === 404) {
    render(mascotEmpty(requested ? 'No results for this round.' : 'No results yet.'), out);
    return;
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data: Dataset = await response.json();
  document.title = `Compare: ${data.label}`;
  $('#title').textContent = data.label;
  if (data.rows.length === 0) {
    render(mascotEmpty('No results yet.'), out);
    return;
  }
  const arms = [...new Set(data.rows.map((r) => r.arm))].sort((a, b) =>
    a === 'current' ? -1 : b === 'current' ? 1 : a.localeCompare(b),
  );
  const named = variantNames(arms.map(armLabel));
  names = named.names;
  $('#shared').textContent = sharedLine(named.shared);
  const n = (k: string) => data.rows.filter((r) => r.kind === k).length;
  const device = data.device === undefined ? [] : [deviceLabel(data.device)];
  $('#meta').textContent = [...device, `${arms.length} variants`, `${n('start')} runs`, `${n('seek')} jumps`].join(
    ' · ',
  );
  for (const [kind, title] of [
    ['seek', 'Jump time'],
    ['start', 'First picture'],
  ] as const) {
    const sec = document.createElement('section');
    sec.append(Object.assign(document.createElement('h2'), { textContent: title }));
    sec.append(
      strip(
        data.rows.filter((r) => r.kind === kind),
        arms,
        title,
      ),
    );
    out.append(sec);
  }
  const tsec = document.createElement('section');
  tsec.append(Object.assign(document.createElement('h2'), { textContent: 'Summary' }));
  tsec.append(table(data.rows, arms));
  out.append(tsec);
}
main().catch((e) => {
  $('#charts').textContent = `Could not load results: ${e}`;
});
