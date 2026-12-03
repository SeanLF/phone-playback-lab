// The Mac's live view of a round (www/run/): follows the lab's event stream, folds it into the round
// (ui/round.ts) and draws runPage(round) (ui/run-spec.ts) with json-render. Every event, and a tick while a
// test runs, builds the spec again; React keeps the parts whose ids did not change.
import { createRoot } from 'react-dom/client';
import { $ } from './dom.ts';
import type { Stored } from './events.ts';
import { type RoundState, reduce } from './round.ts';
import { connectingPage, noRoundPage, runPage } from './run-spec.ts';
import { view } from './view-registry.tsx';

const main = $('main');
const pill = $('#pill');
const root = createRoot(main);
let round: RoundState | null = null;
// connecting: never had the stream; quiet: connected and no round came; lost: the stream dropped.
let conn: 'connecting' | 'open' | 'lost' = 'connecting';
let quiet = false;
let last: { label: string } | null = null;
// A fast connect never flashes the connecting line.
let patient = false;

const running = () => round?.tests.some((t) => t.status === 'running') ?? false;

function draw(now = Date.now()): void {
  pill.hidden = conn !== 'lost';
  main.classList.toggle('stale', conn === 'lost' && round !== null);
  if (round) root.render(view(runPage(round, now)));
  else if (conn === 'open' && quiet) root.render(view(noRoundPage(last)));
  else root.render(patient ? view(connectingPage()) : null);
}

// The time left and the stop being measured change with the clock.
let ticker = 0;
function tick(): void {
  const on = conn === 'open' && running();
  if (on && !ticker) ticker = window.setInterval(() => draw(), 1000);
  if (!on && ticker) {
    clearInterval(ticker);
    ticker = 0;
  }
}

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
    round = reduce(round, event);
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
setTimeout(() => {
  patient = true;
  draw();
}, 200);
connect();
draw();
