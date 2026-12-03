// The Mac's live view of a round (www/run/): follows the lab's event stream and draws the round's
// standings per variant, its metro line (ui/metro.ts) and its jump times (ui/strip.ts). Click a
// station to open its stops; the running test opens by itself.
import { html, nothing, render } from 'lit-html';
import { pageLabel } from './arms.ts';
import { $ } from './dom.ts';
import type { Stored } from './events.ts';
import { fmtMs } from './format.ts';
import { fitNames, sameFit } from './label-fit.ts';
import { sync } from './line-fill.ts';
import { stopName } from './metro.ts';
import { type RoundState, reduce, stops, summary } from './round.ts';
import { noRound, roundView, skeleton, timeLeft } from './run-view.ts';
import { eta, liveStop } from './standings.ts';

const main = $('main');
const tip = $('#tip');
const pill = $('#pill');
let round: RoundState | null = null;
let picked: string | null = null;
// connecting: never had the stream; quiet: connected and no round came; lost: the stream dropped.
let conn: 'connecting' | 'open' | 'lost' = 'connecting';
let quiet = false;
let last: { label: string } | null = null;

const running = () => round?.tests.find((t) => t.status === 'running');
const clockAt = (now: number) => {
  const active = running();
  return {
    left: round ? timeLeft(eta(round, now).leftMs) : '',
    phase: active ? liveStop(active, now)?.phase : undefined,
  };
};
let shownClock = clockAt(0);

function draw(now = Date.now(), clock = clockAt(now), syncTrack = true): void {
  shownClock = clock;
  pill.hidden = conn !== 'lost';
  main.classList.toggle('stale', conn === 'lost' && round !== null);
  // Every banked round, from any state but connecting.
  const all = html`<a class="go" href="/results/">Every round</a>`;
  if (round) {
    const current = round;
    const view = () => html`${roundView(current, picked ?? running()?.test ?? null, now, clock.left, shown)}${all}`;
    render(view(), main);
    // The names' room depends on the numbers, which the first render just laid out; one more render if a name changed.
    const next = fitNames(main);
    if (!sameFit(next, shown)) {
      shown = next;
      render(view(), main);
    }
  } else render(conn === 'open' && quiet ? html`${noRound(last)}${all}` : skeleton(), main);
  if (syncTrack) sync(main);
}

// Station names shortened to fit their rows (ui/label-fit.ts), by station id.
let shown = new Map<string, string>();
// The name room changes with the width, so the round is laid out again when the page is resized.
new ResizeObserver(() => draw()).observe(main);

// A tick can change the finish estimate or infer that a legacy test has started its next jump.
// Recorded durations only change when a result arrives.
function refreshClock(): void {
  const now = Date.now();
  const clock = clockAt(now);
  const phaseChanged = clock.phase !== shownClock.phase;
  if (phaseChanged || clock.left !== shownClock.left) draw(now, clock, phaseChanged);
}

let ticker = 0;
function tick(): void {
  const on = conn === 'open' && running() !== undefined;
  if (on && !ticker) ticker = window.setInterval(refreshClock, 250);
  if (!on && ticker) {
    clearInterval(ticker);
    ticker = 0;
  }
}

// Hover (or focus) a station, stop or dot for its details.
function details(id: string) {
  const [test, stop] = id.split('#');
  const t = round?.tests.find((x) => x.test === test);
  if (!t) return nothing;
  const where = html`<br><span class="muted">${pageLabel(t.page)}</span>`;
  if (stop !== undefined) {
    const i = Number(stop);
    const s = stops(t)[i];
    if (!s) return nothing;
    return html`<b>${stopName(s, i)}</b> · ${s.made ? fmtMs(s.ms) : 'Not reported'}${s.why ? html`<br><span class="bad">${s.why}</span>` : nothing}${where}${s.at ? html`<br><span class="muted">${s.at.slice(11, 19)}</span>` : nothing}`;
  }
  const s = summary(t);
  const n = (round?.tests.indexOf(t) ?? 0) + 1;
  return html`<b>Test ${n}</b> · ${t.status}${where}
    ${s.why.length ? html`<br><span class="bad">${s.failed} failed: ${s.why.join(', ')}</span>` : nothing}
    ${t.startup ? html`<br><span class="muted">arm ${t.startup.arm} · ${t.startup.clock} clock</span>` : nothing}
    <br><span class="muted">${t.page}</span>`;
}
const target = (e: Event) => (e.target as Element).closest<SVGGElement>('[data-id]');
const show = (g: SVGGElement | null) => {
  if (!g?.dataset['id']) {
    tip.removeAttribute('data-on');
    return;
  }
  render(details(g.dataset['id']), tip);
  // Below the row (or dot), lined up with its text, so the row itself stays readable.
  const row = (g.querySelector('.hit') ?? g).getBoundingClientRect();
  const text = (g.querySelector('text') ?? g).getBoundingClientRect();
  const left = Math.min(text.left, window.innerWidth - tip.offsetWidth - 12);
  tip.style.left = `${Math.max(12, left) + window.scrollX}px`;
  tip.style.top = `${row.bottom + window.scrollY + 2}px`;
  tip.setAttribute('data-on', '');
};
// Hover (or tap) a standings value that is a single jump to pick out its dot on the strip.
let lit: Element | null = null;
const light = (from: EventTarget | null) => {
  const id = from instanceof Element ? from.closest<HTMLElement>('[data-dot]')?.dataset['dot'] : undefined;
  const dot = id ? main.querySelector(`.sdot[data-id="${CSS.escape(id)}"]`) : null;
  if (dot === lit) return;
  lit?.classList.remove('hl');
  dot?.classList.add('hl');
  lit = dot;
};
main.addEventListener('pointerover', (e) => {
  show(target(e));
  light(e.target);
});
main.addEventListener('pointerleave', () => {
  show(null);
  light(null);
});
main.addEventListener('focusin', (e) => show(target(e)));
main.addEventListener('focusout', () => show(null));
main.addEventListener('click', (e) => {
  const g = target(e);
  const id = g?.dataset['id'];
  if (!id || id.includes('#') || !g?.classList.contains('station')) return;
  picked = picked === id ? null : id;
  draw();
});
main.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && target(e)?.classList.contains('station')) {
    e.preventDefault();
    (e.target as Element).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }
});

// No plan within half a second of connecting: the server has no round to replay.
let quietTimer = 0;
const roundEvents = new Set<Stored['type']>([
  'plan',
  'test-start',
  'step-start',
  'startup',
  'jump',
  'test-done',
  'test-failed',
  'test-interrupted',
]);

function connect(): void {
  const source = new EventSource('/events');
  source.addEventListener('open', () => {
    conn = 'open';
    clearTimeout(quietTimer);
    quietTimer = window.setTimeout(() => {
      quiet = true;
      draw();
    }, 500);
    draw();
    tick();
  });
  source.addEventListener('error', () => {
    if (conn === 'open') conn = 'lost';
    // A refused stream (server restarting with an error) is not retried by the browser; retry here.
    if (source.readyState === EventSource.CLOSED) setTimeout(connect, 2000);
    draw();
    tick();
  });
  source.addEventListener('message', (e: MessageEvent<string>) => {
    const event = JSON.parse(e.data) as Stored;
    if (!roundEvents.has(event.type)) return;
    const before = round?.round;
    const active = running()?.test;
    round = reduce(round, event);
    // A station picked for inspection stays open until the live track moves on.
    if (round?.round !== before || running()?.test !== active) picked = null;
    if (event.type === 'plan') document.title = `Run: ${event.label}`;
    draw();
    tick();
  });
}

fetch('/data/latest.json', { cache: 'no-store' })
  .then((r) => (r.ok ? (r.json() as Promise<{ label: string }>) : null))
  .then((d) => {
    last = d && typeof d.label === 'string' ? { label: d.label } : null;
    draw();
  })
  .catch(() => {});
connect();
draw();
