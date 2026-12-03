// The phone's test remote: stays the top page so the wake lock and the event streams survive each
// test; tests load in iframes, one per slot (ui/slots.ts), stacked so every video is on screen. The
// status pill shows the round's progress (from the lab's event stream) with a ring, or the running
// test's title when no round is planned. A test asked for with frame=0 runs in this document instead, with
// no iframe (ui/slots.ts, #34): its module is imported fresh, mounted in #solo and unmounted before whatever
// comes next. Served at /remote.html and at /sws/remote.html, inside the Service Worker's scope, which those
// tests need; so every URL here is absolute. It tells the Mac its state as events: the hash of its own
// built files (remote) each time its control stream opens, and whether its screen stays on (screen)
// whenever that changes; the Mac's preflight and round runner go by them (server/preflight.ts,
// server/runner.ts).
import { $ } from './dom.ts';
import { DESKTOP_REMOTE_ID, type Stored } from './events.ts';
import { pill } from './pill.ts';
import { finished, type RoundState, reduce } from './round.ts';
import { debug, send } from './send.ts';
import { type Go, mount, placement } from './slots.ts';
import type * as Sws from './sws.ts';

const bar = $('#bar');
const msg = $('#msg');
const ring = $('#ring');
const frame = $<HTMLIFrameElement>('#f');
const framesBox = $('#frames');
const solo = $('#solo');
const firstFrame = new Promise<void>((resolve) => {
  function loaded() {
    const doc = frame.contentDocument;
    if (!doc || doc.URL === 'about:blank' || doc.readyState !== 'complete') return;
    frame.removeEventListener('load', loaded);
    resolve();
  }
  frame.addEventListener('load', loaded);
  // A failed load (the Mac unreachable) still ends the wait.
  frame.addEventListener('error', () => resolve(), { once: true });
  loaded();
});

function firstConnection(source: EventSource): Promise<void> {
  return new Promise((resolve) => {
    const settled = () => {
      source.removeEventListener('open', settled);
      source.removeEventListener('error', settled);
      resolve();
    };
    source.addEventListener('open', settled);
    source.addEventListener('error', settled);
  });
}

// The frames on screen, by slot; slot 0 is always #f. Frames past a layout's size are removed, which
// unloads their pages and stops their video.
const frames: HTMLIFrameElement[] = [frame];
const FRAME_PENDING_MS = 5000;
const pendingTimers = new WeakMap<HTMLIFrameElement, number>();

function clearPending(f: HTMLIFrameElement): void {
  clearTimeout(pendingTimers.get(f));
  pendingTimers.delete(f);
  f.parentElement?.removeAttribute('data-pending');
}

function watchFrame(f: HTMLIFrameElement): void {
  f.addEventListener('load', () => {
    // An about:blank or earlier document's load must not uncover the pending test.
    if (f.contentDocument?.URL === f.src) clearPending(f);
  });
  f.addEventListener('error', () => clearPending(f));
}
watchFrame(frame);

function layout(of: number): void {
  for (const f of frames.splice(of)) {
    clearPending(f);
    f.parentElement?.remove();
  }
  while (frames.length < of) {
    const f = frame.cloneNode(false) as HTMLIFrameElement;
    f.removeAttribute('id');
    f.removeAttribute('src');
    const slot = document.createElement('div');
    slot.className = 'frame-slot';
    slot.append(f);
    watchFrame(f);
    framesBox.append(slot);
    frames.push(f);
  }
}
// The hash of this remote's own built files (rolldown.config.ts): the Mac reloads it only when they change.
declare const LAB_SHELL: string;
const id = new URLSearchParams(location.search).get('id') ?? (/iPhone/.test(navigator.userAgent) ? 'phone' : 'mac');
const desktop = DESKTOP_REMOTE_ID.test(id) && !/iPhone/.test(navigator.userAgent);
const beacon = (line: string) => debug('remote', line);
const status = (state: 'connected' | 'running' | 'done' | 'error', text: string) => {
  bar.dataset['state'] = state;
  msg.textContent = text;
};

let round: RoundState | null = null;
// A finished round's result turns back to Ready after a minute.
let readyTimer = 0;
// Shows the round's progress; false when there is no round to show.
function showProgress(): boolean {
  clearTimeout(readyTimer);
  if (!round) return false;
  const p = pill(round, Date.now());
  if (p.state === 'ready') {
    delete bar.dataset['progress'];
    bar.removeAttribute('aria-label');
    status('connected', 'Ready');
    return true;
  }
  bar.dataset['progress'] = '';
  if (p.state === 'done') {
    ring.style.setProperty('--p', '1');
    status('done', p.text);
    if (p.failed)
      msg.append(
        ' · ',
        Object.assign(document.createElement('b'), { className: 'bad', textContent: `${p.failed} failed` }),
      );
    readyTimer = window.setTimeout(showProgress, p.until - Date.now());
    bar.setAttribute('aria-label', msg.textContent ?? '');
    return true;
  }
  ring.style.setProperty('--p', String(p.fraction));
  status('running', p.text);
  bar.setAttribute('aria-label', `${p.text}, ${Math.round(p.fraction * 100)}% of the round`);
  return true;
}

let lock: WakeLockSentinel | null = null;
const screen = () =>
  document.visibilityState === 'hidden' ? 'hidden' : desktop || (lock && !lock.released) ? 'awake' : 'unguarded';
const tellScreen = () => send({ type: 'screen', phone: id, state: screen() });
async function wake(): Promise<void> {
  if (desktop) {
    tellScreen();
    return;
  }
  try {
    lock = await navigator.wakeLock.request('screen');
    status('connected', 'Connected · screen stays on');
    lock.addEventListener('release', () => {
      status('error', 'Screen may lock: wake lock released');
      tellScreen();
    });
  } catch {
    // Safari may refuse the lock without a tap (it did after a reload); then a round waits for Start.
    status('error', 'No wake lock: tap Start');
    $('#arm').hidden = false;
  }
  tellScreen();
}
// Back in front without its lock, the page reports once wake() settles: a separate 'unguarded' beacon
// sent first could land after the 'awake' one and leave the Mac thinking the screen may lock.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && lock?.released !== false) void wake();
  else tellScreen();
});
$('#arm button').addEventListener('click', () => {
  $('#arm').hidden = true;
  void wake();
});
const firstWake = wake();

// A go message's page, relative to the site's root (the remote may be at /sws/remote.html).
const sameOrigin = (path: string): URL => {
  const t = new URL(path, `${location.origin}/`);
  if (t.origin !== location.origin) throw new Error('cross-origin go refused');
  return t;
};

// The test running in this document, if any.
let solitary: Sws.TestRun | null = null;
let mounts = 0;
function unmount(): void {
  solitary?.stop();
  solitary = null;
  solo.replaceChildren();
  solo.hidden = true;
  framesBox.hidden = false;
}
// Runs a test page's module here: the frames are emptied (their pages unload, their video stops) and hidden.
async function frameless(page: URL, module: string): Promise<void> {
  layout(1);
  clearPending(frame);
  frame.src = 'about:blank';
  framesBox.hidden = true;
  solo.hidden = false;
  const main = solo.appendChild(document.createElement('main'));
  const test = page.searchParams.get('r');
  try {
    // A new URL each time, so the module and everything it imports run afresh, as in a newly loaded page.
    const m = (await import(`${module}?mount=${++mounts}`)) as typeof Sws;
    // Another page came meanwhile.
    if (!main.isConnected) return;
    solitary = m.run(main, page.searchParams, true);
    if (!round) status('running', solitary.title);
  } catch (e) {
    if (!main.isConnected) return;
    const state = document.createElement('p');
    state.className = 'state failed';
    state.setAttribute('role', 'status');
    state.textContent = 'Failed: The test page could not load';
    main.replaceChildren(state);
    if (!round) status('connected', 'Connected');
    if (test) send({ type: 'test-failed', test, reason: `Its module didn't load: ${String(e)}`.slice(0, 300) });
  }
}
document.title = `Test remote: ${id}`;
const control = new EventSource(`/ctl/events?page=remote&id=${id}`);
control.addEventListener('message', (e: MessageEvent<string>) => {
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
    clearTimeout(readyTimer);
    delete bar.dataset['progress'];
  }
  const page = sameOrigin(go);
  const how = mount(go, at, location.pathname);
  unmount();
  if (how.kind === 'refused') {
    const test = page.searchParams.get('r');
    if (test) send({ type: 'test-failed', test, reason: how.why });
    beacon(`refused ${go}: ${how.why}`);
    return;
  }
  if (!showProgress()) status('running', 'Loading test…');
  if (how.kind === 'frameless') {
    void frameless(page, how.module);
    beacon(`go ${go} without an iframe`);
    return;
  }
  layout(at.of);
  const target = frames[at.slot];
  if (target) {
    clearPending(target);
    if (page.pathname !== '/idle.html') {
      target.parentElement?.setAttribute('data-pending', '');
      pendingTimers.set(
        target,
        window.setTimeout(() => clearPending(target), FRAME_PENDING_MS),
      );
    }
    target.src = page.href;
  }
  beacon(at.of > 1 ? `go ${go} slot ${at.slot + 1} of ${at.of}` : `go ${go}`);
});
// The Mac pings every few seconds; a phone that doesn't answer is not connected (server/phones.ts).
control.addEventListener('ping', () => navigator.sendBeacon(`/ctl/alive?id=${id}`));
control.addEventListener('error', () => status('error', 'Disconnected from the Mac, retrying…'));
control.addEventListener('open', () => {
  send({ type: 'remote', phone: id, shell: LAB_SHELL });
  tellScreen();
  if (!showProgress() && bar.dataset['state'] !== 'running') status('connected', 'Connected');
});

// The round's progress; on reconnect the server replays the round from its plan, so this rebuilds.
const lab = new EventSource('/events');
lab.addEventListener('message', (e: MessageEvent<string>) => {
  round = reduce(round, JSON.parse(e.data) as Stored);
  showProgress();
});

// Without a round, show the test by its own title; pages may refine it after loading.
frame.addEventListener('load', () => {
  const show = () => {
    const t = frame.contentDocument?.title;
    if (t && !round) status('running', t);
  };
  show();
  setTimeout(show, 1500);
});

// Keep the skeleton up until the iframe has loaded and the initial wake and connection states are known,
// at most 5 s: past that, the pill and the Start button must show whatever is wrong (Mac down, no wake lock).
const SKELETON_MAX_MS = 5000;
const settled = Promise.all([firstFrame, firstWake, firstConnection(control), firstConnection(lab)]);
const capped = new Promise<void>((resolve) => setTimeout(resolve, SKELETON_MAX_MS));
void Promise.race([settled, capped]).then(() => {
  document.body.removeAttribute('data-loading');
});
