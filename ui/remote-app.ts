// The phone's test remote app: what the remote's loader (ui/remote-loader.ts) mounts and swaps in place, so
// the wake lock and the event streams the loader holds survive a change here. It stays the top page while
// tests load in iframes, one per slot (ui/remote-frames.ts). Between tests it shows the screen the Mac
// describes as a view (ui/remote-view.ts); over a test, the status pill shows the round's progress (from
// the lab's event stream) with a ring, or the running test's title when no round is planned. It tells the
// Mac its state as events: the hashes of the loader and of this app (remote) each time its control stream
// opens, and whether its screen stays on (screen); the Mac's preflight and round runner go by them
// (server/preflight.ts, server/runner.ts). The Mac's `app` event on the control stream names the app it
// wants; the app forwards it to the loader (ctx.update). start() sets everything up and the function it
// returns tears all of it down: streams closed, timers cleared, listeners removed, DOM and styles gone.
import { $ } from './dom.ts';
import type { Stored } from './events.ts';
import { pill } from './pill.ts';
import type { Ctx } from './remote-ctx.ts';
import { frames } from './remote-frames.ts';
import { MARKUP } from './remote-markup.ts';
import { screenView } from './remote-view.ts';
import { finished, type RoundState, reduce } from './round.ts';
import { debug, send } from './send.ts';
import { type Go, placement } from './slots.ts';

// The hash of this app's built files (rolldown.config.ts), which the loader compares with the announced one.
declare const LAB_APP: string;
export const hash = LAB_APP;

const SKELETON_MAX_MS = 5000;
const STYLES = ['/lab.css', '/view.css', '/remote-app.css'];

// Resolves at the stream's first open or error.
function firstConnection(source: EventSource, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const settled = () => resolve();
    source.addEventListener('open', settled, { once: true, signal });
    source.addEventListener('error', settled, { once: true, signal });
  });
}

// Adds this app's stylesheets, versioned by its hash so a new app never reuses an old copy; resolves when
// they have loaded (or failed to).
function styles(signal: AbortSignal): { links: HTMLLinkElement[]; loaded: Promise<unknown> } {
  const links = STYLES.map((href) => {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `${href}?v=${hash}` });
    document.head.append(link);
    return link;
  });
  const loaded = Promise.all(
    links.map(
      (l) =>
        new Promise<void>((resolve) => {
          l.addEventListener('load', () => resolve(), { once: true, signal });
          l.addEventListener('error', () => resolve(), { once: true, signal });
        }),
    ),
  );
  return { links, loaded };
}

async function startApp(ctx: Ctx, life: AbortController): Promise<void> {
  const { signal } = life;
  const css = styles(signal);
  life.signal.addEventListener('abort', () => {
    for (const l of css.links) l.remove();
  });
  await css.loaded;
  if (signal.aborted) return;
  ctx.slot.innerHTML = MARKUP;
  const bar = $('#bar', ctx.slot);
  const msg = $('#msg', ctx.slot);
  const ring = $('#ring', ctx.slot);
  const view = $('#view', ctx.slot);
  const id = ctx.id;
  const beacon = (line: string) => debug('remote', line);
  const screen = screenView(view, beacon);
  const status = (state: 'connected' | 'running' | 'error', text: string) => {
    bar.dataset['state'] = state;
    msg.textContent = text;
  };

  let round: RoundState | null = null;
  // Shows the running round's progress in the pill; false when there is none. A finished round's result is
  // the Mac's view (server/screens.ts), not the pill.
  function showProgress(): boolean {
    const p = round && pill(round, Date.now());
    if (p?.state !== 'running') return false;
    bar.dataset['progress'] = '';
    ring.style.setProperty('--p', String(p.fraction));
    status('running', p.text);
    bar.setAttribute('aria-label', `${p.text}, ${Math.round(p.fraction * 100)}% of the round`);
    return true;
  }

  // The view covers the frames and the pill while the phone is idle (the Mac's go idle.html), and at the start.
  const idle = (on: boolean) => {
    view.hidden = !on;
    bar.toggleAttribute('data-covered', on);
  };
  idle(true);
  const shown = frames(ctx.slot, { round: () => round, progress: showProgress, status, idle });
  signal.addEventListener('abort', () => {
    shown.stop();
    screen.stop();
  });

  const wake = ctx.wake.note();
  if (wake) status(wake.state, wake.text);
  signal.addEventListener(
    'abort',
    ctx.wake.watch((n) => status(n.state, n.text)),
  );

  const control = new EventSource(`/ctl/events?page=remote&id=${id}`);
  signal.addEventListener('abort', () => control.close());
  control.addEventListener(
    'message',
    (e: MessageEvent<string>) => {
      const msg = JSON.parse(e.data) as Partial<Go>;
      const { go } = msg;
      if (go === 'reload-remote') {
        beacon('reloading');
        location.reload();
        return;
      }
      const at = go ? placement({ ...msg, go }) : null;
      if (!go || !at) return;
      // A page loaded after the round ended is not part of it: drop the round's result.
      if (round?.tests.every(finished)) {
        round = null;
        delete bar.dataset['progress'];
      }
      shown.show(go, at, beacon);
    },
    { signal },
  );
  // The Mac names the app it wants (on connect, and when a new one is built); the loader swaps if it differs.
  control.addEventListener('app', (e) => ctx.update((e as MessageEvent<string>).data), { signal });
  // The Mac pings every few seconds; a phone that doesn't answer is not connected (server/phones.ts).
  control.addEventListener('ping', () => navigator.sendBeacon(`/ctl/alive?id=${id}`), { signal });
  // The screen between tests, sent when the stream opens and whenever it changes.
  control.addEventListener('view', (e) => screen.apply((e as MessageEvent<string>).data), { signal });
  control.addEventListener(
    'error',
    () => {
      status('error', 'Disconnected from the Mac, retrying…');
      screen.offline(true);
    },
    { signal },
  );
  control.addEventListener(
    'open',
    () => {
      screen.offline(false);
      send({ type: 'remote', phone: id, shell: ctx.shell, app: hash });
      ctx.tellScreen();
      if (!showProgress() && bar.dataset['state'] !== 'running') status('connected', 'Connected');
    },
    { signal },
  );

  // The round's progress; on reconnect the server replays the round from its plan, so this rebuilds.
  const lab = new EventSource('/events');
  signal.addEventListener('abort', () => lab.close());
  lab.addEventListener(
    'message',
    (e: MessageEvent<string>) => {
      round = reduce(round, JSON.parse(e.data) as Stored);
      showProgress();
    },
    { signal },
  );

  // Keep the skeleton up until the iframe has loaded and the initial wake and connection states are known,
  // at most 5 s: past that, the pill and the Start button must show whatever is wrong (Mac down, no wake lock).
  let cap = 0;
  const capped = new Promise<void>((resolve) => {
    cap = window.setTimeout(resolve, SKELETON_MAX_MS);
  });
  signal.addEventListener('abort', () => clearTimeout(cap));
  const settled = Promise.all([
    screen.first,
    ctx.wake.first,
    firstConnection(control, signal),
    firstConnection(lab, signal),
  ]);
  void Promise.race([settled, capped]).then(() => {
    clearTimeout(cap);
    if (!signal.aborted) ctx.ready();
  });
}

export async function start(ctx: Ctx): Promise<() => void> {
  const life = new AbortController();
  const stop = () => {
    life.abort();
    ctx.slot.replaceChildren();
  };
  try {
    await startApp(ctx, life);
  } catch (e) {
    stop();
    throw e;
  }
  return stop;
}
