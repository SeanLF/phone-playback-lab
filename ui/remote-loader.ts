// The phone's remote, the part that rarely changes: the Start button and the screen wake lock, which Safari
// grants only after a tap and drops when the page reloads, and a slot where the app mounts (ui/remote-app.ts).
// The app is a module at /remote-app.js. When the Mac announces another version of it (an app event, which
// the app forwards through ctx.update), this stops the running one, imports the new and starts it, with no
// reload: the wake lock, and the tap that took it, stay. Only a change here needs a reload (build.json's shell
// differs from the one the phone reports). Served at /remote.html and at /sws/remote.html, so every URL is absolute.
import { $ } from './dom.ts';
import { DESKTOP_REMOTE_ID } from './events.ts';
import { APP_HASH, type AppModule, type Ctx, type Screen, type WakeNote } from './remote-ctx.ts';
import { send } from './send.ts';

// The hash of this loader's own built files (rolldown.config.ts): the Mac reloads the remote only when it changes.
declare const LAB_SHELL: string;
const RETRY_MS = 3000;

const id = new URLSearchParams(location.search).get('id') ?? (/iPhone/.test(navigator.userAgent) ? 'phone' : 'mac');
const desktop = DESKTOP_REMOTE_ID.test(id) && !/iPhone/.test(navigator.userAgent);
document.title = `Test remote: ${id}`;

let note: WakeNote | null = null;
const watchers = new Set<(n: WakeNote) => void>();
const status = (state: WakeNote['state'], text: string) => {
  note = { state, text };
  for (const w of watchers) w(note);
};

let lock: WakeLockSentinel | null = null;
const screen = (): Screen =>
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

// The app running now, as the hash it was loaded under, and its stop. wanted: the newest hash announced.
let running: { hash: string; stop: () => void } | null = null;
let wanted = '';
let busy = false;

const slot = $('#app');
const ready = () => document.body.removeAttribute('data-loading');
const ctx: Ctx = {
  id,
  desktop,
  shell: LAB_SHELL,
  slot,
  wake: {
    first: firstWake,
    note: () => note,
    watch(fn) {
      watchers.add(fn);
      return () => watchers.delete(fn);
    },
  },
  tellScreen,
  ready,
  update(hash) {
    if (!APP_HASH.test(hash)) return;
    wanted = hash;
    void reconcile();
  },
};

// A module that failed to load stays failed for its URL as long as the document lives (a half-written build,
// say), so each attempt asks for its own; the server ignores the query.
let attempts = 0;
const attempt = (hash: string) => `/remote-app.js?v=${hash || 'served'}&n=${++attempts}`;

// Imports a version of the app first, so one that fails to load leaves the running app alone, then stops the
// running app and starts the new one.
async function mount(url: string, as?: string): Promise<void> {
  const next = (await import(url)) as AppModule;
  running?.stop();
  running = null;
  slot.replaceChildren();
  running = { hash: as ?? next.hash, stop: await next.start(ctx) };
}

// Brings the app to the newest announced version, one swap at a time. The first load asks for the app as
// served, unversioned; its own hash says which version that is. A version that fails is tried again at the
// next announcement of it (the server repeats it when the stream reconnects), not in a loop.
async function reconcile(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    if (!running && !wanted) await mount(attempt(''));
    while (wanted && wanted !== running?.hash) await mount(attempt(wanted), wanted);
  } catch (e) {
    send({ type: 'debug', src: 'remote', line: `app failed to load: ${String(e)}`.slice(0, 300) });
    // With no app there is nothing to show or to carry on with: say so, and try again.
    if (!running) {
      const p = Object.assign(document.createElement('p'), { textContent: 'The remote app could not load.' });
      p.setAttribute('role', 'status');
      slot.replaceChildren(p);
      ready();
      setTimeout(() => void reconcile(), RETRY_MS);
    }
  } finally {
    busy = false;
  }
}
void reconcile();
