// What the live run page shows in each state: a skeleton while connecting, plain words when no round
// runs, else the round's header (progress, finish estimate), its standings per variant, the metro
// line and the jump strip. Rendering only; ui/run.ts owns the state and the event stream.
import { html, nothing, type TemplateResult } from 'lit-html';
import { styleMap } from 'lit-html/directives/style-map.js';
import { fmtMs } from './format.ts';
import { metro } from './metro.ts';
import { progress, type RoundState } from './round.ts';
import { eta, standings, type VariantStanding } from './standings.ts';
import { strip } from './strip.ts';

const compareHref = (data?: string) => (data ? `/compare/?data=${encodeURIComponent(data)}` : '/compare/');

const left = (ms: number) =>
  ms < 60_000 ? `About ${Math.max(1, Math.round(ms / 1000))} s left` : `About ${Math.round(ms / 60_000)} min left`;

function header(r: RoundState, now: number): TemplateResult {
  const p = progress(r);
  const failed = p.failedRuns ? html` · <span class="bad">${p.failedRuns} failed</span>` : nothing;
  const e = eta(r, now);
  const where = p.ended
    ? html`Done · ${p.total} runs${failed}`
    : html`${p.test ? `Test ${p.test} of ${p.total}` : `${p.total} tests planned`}${failed}${
        e.leftMs !== null ? ` · ${left(e.leftMs)}` : ''
      }`;
  const pct = Math.round(p.fraction * 100);
  return html`<header class="head">
    <h1>${r.label}</h1>
    <p class="meta">${where}</p>
    <div class=${`bar ${p.ended ? 'ended' : ''}`} role="progressbar" aria-label="Round progress" aria-valuemin="0"
      aria-valuemax="100" aria-valuenow=${pct}><i style=${styleMap({ transform: `scaleX(${p.fraction})` })}></i></div>
    ${p.ended ? html`<a class="go" href=${compareHref(r.round)}>Compare the results</a>` : nothing}
  </header>`;
}

const num = (ms: number | null) => (ms === null ? html`<span class="muted">–</span>` : fmtMs(ms));

function standingRow(v: VariantStanding): TemplateResult {
  return html`<tr>
    <th scope="row">${v.label}${v.fastest ? html`<span class="tag">Fastest jumps</span>` : nothing}</th>
    <td>${v.runs}<span class="muted"> of ${v.planned}</span></td>
    <td>${num(v.firstPicture)}</td>
    <td>${num(v.typicalJump)}</td>
    <td data-dot=${v.slowestId ?? ''}>${num(v.slowestJump)}</td>
    <td class=${v.failed ? 'bad' : 'muted'}>${v.failed ? v.failed : v.measured ? 'None' : '–'}</td>
  </tr>`;
}

const standingsTable = (vs: VariantStanding[]) => html`<section class="card standings" aria-label="Variants">
  <table class="results">
    <thead><tr><th scope="col">Variant</th><th scope="col">Runs</th><th scope="col">First picture</th>
      <th scope="col">Typical jump</th><th scope="col">Slowest jump</th><th scope="col">Failed</th></tr></thead>
    <tbody>${vs.map(standingRow)}</tbody>
  </table>
</section>`;

export function roundView(r: RoundState, open: string | null, now: number): TemplateResult {
  const vs = standings(r);
  const any = vs.some((v) => v.jumps.length);
  return html`${header(r, now)}${standingsTable(vs)}
    <div class="split">
      <section class="card line" aria-label="Tests in run order">${metro(r, open, now)}</section>
      <section class="card jumps" aria-labelledby="jumps-h">
        <h2 id="jumps-h">Jump times</h2>
        ${any ? strip(vs) : html`<p class="empty">None yet</p>`}
      </section>
    </div>`;
}

export function noRound(last: { label: string } | null): TemplateResult {
  return html`<header class="head">
    <h1>No round running</h1>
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
