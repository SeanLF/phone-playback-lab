// What the live run page shows in each state: a skeleton while connecting, plain words when no round
// runs, else the round's header (progress, finish estimate), its standings per variant, the metro
// line and the jump strip. Rendering only; ui/run.ts owns the state and the event stream.
import { html, nothing, type TemplateResult } from 'lit-html';
import { styleMap } from 'lit-html/directives/style-map.js';
import { fmtMs } from './format.ts';
import { mascot } from './mascot.ts';
import { metro } from './metro.ts';
import { poseLine, roundMood } from './mood.ts';
import { progress, type RoundState } from './round.ts';
import { standings, type VariantStanding } from './standings.ts';
import { strip } from './strip.ts';
import { sharedLine, variantNames } from './variant-names.ts';

const compareHref = (data?: string) => (data ? `/compare/?data=${encodeURIComponent(data)}` : '/compare/');

export const timeLeft = (ms: number | null): string => {
  if (ms === null) return '';
  return ms < 60_000
    ? `About ${Math.max(1, Math.round(ms / 1000))} s left`
    : `About ${Math.round(ms / 60_000)} min left`;
};

function header(r: RoundState, left: string, shared: string): TemplateResult {
  const p = progress(r);
  const { pose } = roundMood(p);
  const failed = p.failedRuns ? html` · <span class="bad">${p.failedRuns} failed</span>` : nothing;
  const count = `${p.total} ${p.total === 1 ? 'test' : 'tests'}`;
  const where = html`<span>${poseLine[pose]}</span> · ${p.ended || p.test ? count : `${count} planned`}${failed}${
    left ? ` · ${left}` : ''
  }`;
  const pct = Math.round(p.fraction * 100);
  return html`<header class="head">
    <div class="round-heading">
      <div><h1>${r.label}</h1>${shared ? html`<p class="meta">${shared}</p>` : nothing}<p class="meta">${where}</p></div>
      ${mascot(pose, p.ended ? 88 : 52)}
    </div>
    <div class=${`bar ${p.ended ? 'ended' : ''}`} role="progressbar" aria-label="Round progress" aria-valuemin="0"
      aria-valuemax="100" aria-valuenow=${pct}><i style=${styleMap({ transform: `scaleX(${p.fraction})` })}></i></div>
    ${p.ended ? html`<a class="go" href=${compareHref(r.round)}>Compare the results</a>` : nothing}
  </header>`;
}

function standingRow(v: VariantStanding, showFastest: boolean, names: ReadonlyMap<string, string>): TemplateResult {
  return html`<tr>
    <th scope="row" title=${v.label}>${names.get(v.label) ?? v.label}${showFastest ? html`<span class="tag" ?data-fastest=${v.fastest}>Fastest jumps</span>` : nothing}</th>
    <td>${v.runs}<span class="muted"> of ${v.planned}</span></td>
    <td class=${v.firstPicture === null ? 'muted' : ''}>${fmtMs(v.firstPicture)}</td>
    <td class=${v.typicalJump === null ? 'muted' : ''}>${fmtMs(v.typicalJump)}</td>
    <td class=${v.slowestJump === null ? 'muted' : ''} data-dot=${v.slowestId ?? ''}>${fmtMs(v.slowestJump)}</td>
    <td class=${v.failed ? 'bad' : 'muted'}>${v.failed ? v.failed : v.measured ? 'None' : '–'}</td>
  </tr>`;
}

const standingsTable = (
  vs: VariantStanding[],
  names: ReadonlyMap<string, string>,
) => html`<section class="card standings" aria-label="Variants">
  <table class="results">
    <thead><tr><th scope="col">Variant</th><th scope="col">Runs</th><th scope="col">First picture</th>
      <th scope="col">Typical jump</th><th scope="col">Slowest jump</th><th scope="col">Failed</th></tr></thead>
    <tbody>${vs.map((v) => standingRow(v, vs.length > 1, names))}</tbody>
  </table>
</section>`;

export function roundView(
  r: RoundState,
  open: string | null,
  now: number,
  left: string,
  shown: ReadonlyMap<string, string>,
): TemplateResult {
  const vs = standings(r);
  const any = vs.some((v) => v.jumps.length);
  const { shared, names } = variantNames(vs.map((v) => v.label));
  return html`${header(r, left, sharedLine(shared))}${standingsTable(vs, names)}
    <div class="split">
      <section class="card line" aria-label="Tests in run order">${metro(r, open, now, shown, names)}</section>
      <section class="card jumps" aria-labelledby="jumps-h">
        <h2 id="jumps-h">Jump times</h2>
        ${any ? strip(vs, names) : html`<p class="empty">None yet</p>`}
      </section>
    </div>`;
}

export function noRound(last: { label: string } | null): TemplateResult {
  const { pose } = roundMood(null);
  return html`<header class="head mascot-empty">
    ${mascot(pose, 192)}
    <h1>${poseLine[pose]}</h1>
    <p class="meta">Start one with <code>node tools/run.ts</code>.</p>
    ${last ? html`<a class="go" href=${compareHref()}>Last results: ${last.label}</a>` : nothing}
  </header>`;
}

const bar = (w: string) => html`<i class="sk" style=${styleMap({ width: w })}></i>`;

// The page's shape while the stream connects; shown only after 200 ms (CSS), so a fast connect
// never flashes it.
export function skeleton(): TemplateResult {
  const widths = ['46%', '38%', '52%', '40%', '48%', '36%'];
  return html`<div class="skeleton" aria-busy="true" aria-label="Connecting to the lab">
    <header class="head">${bar('min(420px, 70%)')}<p class="meta">${bar('180px')}</p><div class="bar"></div></header>
    <section class="card standings">${[0, 1, 2].map(() => html`<div class="sk-row">${bar('30%')}${bar('12%')}${bar('12%')}${bar('12%')}</div>`)}</section>
    <div class="split">
      <section class="card line"><ol class="sk-metro">${widths.map((w) => html`<li><b></b>${bar(w)}</li>`)}</ol></section>
      <section class="card jumps">${[0, 1, 2].map(() => html`<div class="sk-row">${bar('24%')}</div><div class="sk-row">${bar('80%')}</div>`)}</section>
    </div>
  </div>`;
}
