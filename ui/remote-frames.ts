// What the remote's app (ui/remote-app.ts) shows under its pill: the test pages, one iframe per slot
// (ui/slots.ts), stacked so every video is on screen; or, for a test asked for with frame=0, the page's
// module run in #solo, no iframe (#34). stop() clears every timer and listener set up here.
import { $ } from './dom.ts';
import type { RoundState } from './round.ts';
import { send } from './send.ts';
import { mount, type Placement } from './slots.ts';
import type * as Sws from './sws.ts';

const FRAME_PENDING_MS = 5000;

export interface Host {
  round: () => RoundState | null;
  // Shows the round's progress in the pill; false when there is no round to show.
  progress: () => boolean;
  status: (state: 'connected' | 'running' | 'done' | 'error', text: string) => void;
}

// A go message's page, relative to the site's root (the remote may be at /sws/remote.html).
const sameOrigin = (path: string): URL => {
  const t = new URL(path, `${location.origin}/`);
  if (t.origin !== location.origin) throw new Error('cross-origin go refused');
  return t;
};

export function frames(root: HTMLElement, host: Host) {
  const life = new AbortController();
  const frame = $<HTMLIFrameElement>('#f', root);
  const box = $('#frames', root);
  const solo = $('#solo', root);
  const timers = new Set<number>();
  const later = (fn: () => void, ms: number): number => {
    const t = window.setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
    return t;
  };
  const listen = (f: HTMLIFrameElement, type: string, fn: () => void) =>
    f.addEventListener(type, fn, { signal: life.signal });

  const firstFrame = new Promise<void>((resolve) => {
    function loaded() {
      const doc = frame.contentDocument;
      if (!doc || doc.URL === 'about:blank' || doc.readyState !== 'complete') return;
      frame.removeEventListener('load', loaded);
      resolve();
    }
    frame.addEventListener('load', loaded, { signal: life.signal });
    // A failed load (the Mac unreachable) still ends the wait.
    frame.addEventListener('error', () => resolve(), { once: true, signal: life.signal });
    loaded();
  });

  // The frames on screen, by slot; slot 0 is always #f. Frames past a layout's size are removed, which
  // unloads their pages and stops their video.
  const all: HTMLIFrameElement[] = [frame];
  const pending = new WeakMap<HTMLIFrameElement, number>();
  function clearPending(f: HTMLIFrameElement): void {
    const t = pending.get(f);
    if (t !== undefined) {
      clearTimeout(t);
      timers.delete(t);
    }
    pending.delete(f);
    f.parentElement?.removeAttribute('data-pending');
  }
  function watch(f: HTMLIFrameElement): void {
    listen(f, 'load', () => {
      // An about:blank or earlier document's load must not uncover the pending test.
      if (f.contentDocument?.URL === f.src) clearPending(f);
    });
    listen(f, 'error', () => clearPending(f));
  }
  watch(frame);

  function layout(of: number): void {
    for (const f of all.splice(of)) {
      clearPending(f);
      f.parentElement?.remove();
    }
    while (all.length < of) {
      const f = frame.cloneNode(false) as HTMLIFrameElement;
      f.removeAttribute('id');
      f.removeAttribute('src');
      const slot = document.createElement('div');
      slot.className = 'frame-slot';
      slot.append(f);
      watch(f);
      box.append(slot);
      all.push(f);
    }
  }

  // The test running in this document, if any.
  let solitary: Sws.TestRun | null = null;
  let mounts = 0;
  function unmount(): void {
    solitary?.stop();
    solitary = null;
    solo.replaceChildren();
    solo.hidden = true;
    box.hidden = false;
  }
  // Runs a test page's module here: the frames are emptied (their pages unload, their video stops) and hidden.
  async function frameless(page: URL, module: string): Promise<void> {
    layout(1);
    clearPending(frame);
    frame.src = 'about:blank';
    box.hidden = true;
    solo.hidden = false;
    const main = solo.appendChild(document.createElement('main'));
    const test = page.searchParams.get('r');
    try {
      // A new URL each time, so the module and everything it imports run afresh, as in a newly loaded page.
      const m = (await import(`${module}?mount=${++mounts}`)) as typeof Sws;
      // Another page came meanwhile.
      if (!main.isConnected) return;
      solitary = m.run(main, page.searchParams, true);
      if (!host.round()) host.status('running', solitary.title);
    } catch (e) {
      if (!main.isConnected) return;
      const state = document.createElement('p');
      state.className = 'state failed';
      state.setAttribute('role', 'status');
      state.textContent = 'Failed: The test page could not load';
      main.replaceChildren(state);
      if (!host.round()) host.status('connected', 'Connected');
      if (test) send({ type: 'test-failed', test, reason: `Its module didn't load: ${String(e)}`.slice(0, 300) });
    }
  }

  // Loads a page into a frame, which stays covered by the black box until it has loaded (or 5 s).
  function load(target: HTMLIFrameElement, page: URL): void {
    clearPending(target);
    if (page.pathname !== '/idle.html') {
      target.parentElement?.setAttribute('data-pending', '');
      pending.set(
        target,
        later(() => clearPending(target), FRAME_PENDING_MS),
      );
    }
    target.src = page.href;
  }

  // Shows a go message's page, placed `at`; the first unmounts whatever test ran without an iframe.
  function show(go: string, at: Placement, beacon: (line: string) => void): void {
    const page = sameOrigin(go);
    const how = mount(go, at, location.pathname);
    unmount();
    if (how.kind === 'refused') {
      const test = page.searchParams.get('r');
      if (test) send({ type: 'test-failed', test, reason: how.why });
      beacon(`refused ${go}: ${how.why}`);
      return;
    }
    if (!host.progress()) host.status('running', 'Loading test…');
    if (how.kind === 'frameless') {
      void frameless(page, how.module);
      beacon(`go ${go} without an iframe`);
      return;
    }
    layout(at.of);
    const target = all[at.slot];
    if (target) load(target, page);
    beacon(at.of > 1 ? `go ${go} slot ${at.slot + 1} of ${at.of}` : `go ${go}`);
  }

  // Without a round, show the test by its own title; pages may refine it after loading.
  listen(frame, 'load', () => {
    const title = () => {
      const t = frame.contentDocument?.title;
      if (t && !host.round()) host.status('running', t);
    };
    title();
    later(title, 1500);
  });

  return {
    firstFrame,
    show,
    stop() {
      life.abort();
      for (const t of timers) clearTimeout(t);
      timers.clear();
      unmount();
    },
  };
}
