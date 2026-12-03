// The results bank (www/results/): every round in results/, newest first, each opening its comparison;
// pools of rounds measured the same way (same media bytes, link and jump plans); the settled findings.
// Its data, www/results/bank.json, is derived at build time (server/bank-pages.ts).
import { html, nothing, render, type TemplateResult } from 'lit-html';
import { armLabel } from './arms.ts';
import { $ } from './dom.ts';
import { fmtClock, fmtMs } from './format.ts';
import { mascotEmpty } from './mascot.ts';
import type { Bank, BankRound, Finding, Meta, Pool, Summary } from './results-data.ts';
import { deviceLabel } from './results-data.ts';
import { sharedLine, variantNames } from './variant-names.ts';

const main = $('main');

const LINKS: Record<Meta['link'], string> = { sim: 'Simulated bad link', wifi: 'Wi-Fi', cellular: 'Cellular' };
// A simulated link says which network it ran over; a real one is that network.
const linkText = (m: Pick<Meta, 'link' | 'sim' | 'path'>): string =>
  m.sim
    ? `${LINKS.sim}${m.path === 'wifi' ? ` over ${LINKS.wifi}` : ''}, ${m.sim.delayMs}–${m.sim.delayMs + m.sim.jitterMs} ms, ${m.sim.bwKbps / 1000} Mbit/s`
    : LINKS[m.link];
const fileName = (file: string) => file.replace(/^media\//, '');
const mediaText = (media: Meta['media']) => media.map((m) => fileName(m.file)).join(', ');
const when = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const compareHref = (id: string) => `/compare/?data=${encodeURIComponent(id)}`;
const plans = (jumps: number[][]) => jumps.map((j) => j.map(fmtClock).join(', ')).join('; ');

const num = (ms: number | null) => (ms === null ? html`<span class="muted">–</span>` : fmtMs(ms));

// The line under a card's title naming what every variant in it shares, and the table of the variants.
function table(summary: Summary[], label: string): TemplateResult {
  const { shared, names } = variantNames(summary.map((s) => armLabel(s.arm)));
  const line = sharedLine(shared);
  return html`${line ? html`<p class="meta shared">${line}</p>` : nothing}<table class="results" aria-label=${label}>
    <thead><tr><th scope="col">Variant</th><th scope="col">Runs</th><th scope="col">First picture</th>
      <th scope="col">Typical jump</th><th scope="col">Slowest jump</th><th scope="col">Failed</th></tr></thead>
    <tbody>${summary.map(
      (s) => html`<tr>
        <th scope="row" title=${armLabel(s.arm)}>${names.get(armLabel(s.arm))}</th>
        <td>${s.runs}</td>
        <td>${num(s.firstPicture)}</td>
        <td>${num(s.typicalJump)}</td>
        <td>${num(s.slowestJump)}</td>
        <td class=${s.failed ? 'bad' : 'muted'}>${s.failed ? html`${s.failed}<span class="muted"> of ${s.of}</span>` : 'None'}</td>
      </tr>`,
    )}</tbody>
  </table>`;
}

// Media whose bytes aren't the ones media/manifest.json lists: another encode of the same recipe.
const offManifest = (media: Meta['media']) =>
  media.some((m) => !m.matchesManifest)
    ? html`<span class="note">Media hash differs from media/manifest.json</span>`
    : nothing;

function roundCard(r: BankRound): TemplateResult {
  const m = r.meta;
  const commit = m.commit ? html`<code>${m.commit.slice(0, 9)}</code>` : 'commit not recorded';
  return html`<article class="card round" id=${r.id}>
    <a class="title" href=${compareHref(r.id)}>
      <h3>${m.label}</h3>
      <span class="go">Compare</span>
    </a>
    <p class="meta">
      <time datetime=${m.started}>${when.format(new Date(m.started))}</time> · ${linkText(m)} ·
      ${mediaText(m.media)} · ${deviceLabel(m.device)} · ${commit}
      <br><code>${r.id}</code>${offManifest(m.media)}
    </p>
    ${table(r.summary, `${m.label}: variants`)}
  </article>`;
}

function poolCard(p: Pool, byId: Map<string, BankRound>): TemplateResult {
  return html`<article class="card pool">
    <h3>${deviceLabel(p.device)} · ${linkText(p)} · ${mediaText(p.media)}</h3>
    <p class="meta">
      ${p.rounds.length} rounds:
      ${p.rounds.map((id, i) => html`${i ? ', ' : ''}<a href=${`#${id}`}>${byId.get(id)?.meta.label ?? id}</a>`)}
      <br>Jumps to ${plans(p.jumps)}
    </p>
    ${table(p.summary, `Pooled: ${linkText(p)}`)}
  </article>`;
}

const findingItem = (f: Finding) =>
  html`<li>${f.text} <span class="muted">(${f.rounds.map((id, i) => html`${i ? ', ' : ''}<a href=${`#${id}`}>${id}</a>`)})</span></li>`;

function view(b: Bank): TemplateResult {
  const byId = new Map(b.rounds.map((r) => [r.id, r]));
  const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
  return html`<header class="head">
      <h1>Results</h1>
      ${b.rounds.length ? html`<p class="meta">${count(b.rounds.length, 'round')} · pooled only across the same media, link and jumps</p>` : nothing}
      <a class="go" href="/run/">Live run</a>
    </header>
    <section aria-labelledby="settled-h">
      <h2 id="settled-h">Settled</h2>
      ${
        b.findings.length
          ? html`<ul class="card findings">${b.findings.map(findingItem)}</ul>`
          : html`<p class="card empty">None yet. A finding is settled once results/FINDINGS.md names its rounds.</p>`
      }
    </section>
    ${
      b.pools.length
        ? html`<section aria-labelledby="pooled-h">
          <h2 id="pooled-h">Pooled</h2>
          ${b.pools.map((p) => poolCard(p, byId))}
        </section>`
        : nothing
    }
    <section aria-labelledby="rounds-h">
      <h2 id="rounds-h">Rounds, newest first</h2>
      ${b.rounds.length ? b.rounds.map(roundCard) : mascotEmpty('No round banked yet.')}
    </section>`;
}

fetch('/results/bank.json', { cache: 'no-store' })
  .then((r) => {
    if (!r.ok) throw new Error(`/results/bank.json: ${r.status}; run \`mise run build\``);
    return r.json() as Promise<Bank>;
  })
  .then((b) => render(view(b), main))
  .catch((e: unknown) => render(html`<h1>Results</h1><p class="card empty">${String(e)}</p>`, main));
