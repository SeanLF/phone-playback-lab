// A new remote app swaps in without a reload, in headless WebKit (www/ built; the files are served from disk
// with the control and event streams stubbed). The loader (ui/remote-loader.ts) holds the wake lock; the app
// (ui/remote-app.ts) mounts into it. Asserts, across swaps announced on the control stream (the `app` event):
// each new app hash is imported once and an announcement repeated changes nothing; the old app's two
// EventSources are closed and its timers and listeners are gone; the page was not reloaded; and the wake
// lock was requested once, is the same object, and was never released.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Browser, Page } from 'playwright';
import { screenFor } from '../server/screens.ts';
import { checkNoRepeats } from './screen-text.ts';

const origin = 'http://swap.test';
const FILES: Record<string, string> = {
  '/remote.html': 'text/html',
  '/view.css': 'text/css',
  '/lab.css': 'text/css',
  '/remote-app.css': 'text/css',
  '/remote-loader.js': 'text/javascript',
  '/remote-app.js': 'text/javascript',
};

// Page side: stubs that count what the remote opens, and what a swap must leave behind.
// The Mac's first view, as the control stream sends it on connect: the Ready screen.
const READY = JSON.stringify(screenFor(null, 0, 0));
const init = `
  const live = { timers: new Map(), listeners: new Map() };
  let seq = 0;
  globalThis.swap = { live, sources: [], beacons: [], wake: { requests: 0, releases: 0, locks: [] }, mark: () => seq };
  for (const [set, clear] of [['setTimeout', 'clearTimeout'], ['setInterval', 'clearInterval']]) {
    const [make, drop] = [window[set], window[clear]];
    window[set] = (fn, ms, ...args) => {
      const id = make(set === 'setTimeout' ? (...a) => { live.timers.delete(id); fn(...a); } : fn, ms, ...args);
      live.timers.set(id, ++seq);
      return id;
    };
    window[clear] = (id) => { live.timers.delete(id); drop(id); };
  }
  // Listeners with no once; one that names a signal ends when it aborts.
  const [add, remove] = [EventTarget.prototype.addEventListener, EventTarget.prototype.removeEventListener];
  const key = (t, type, fn, o) => [t, type, fn, typeof o === 'boolean' ? o : !!o?.capture];
  const same = ([t, type, fn, c], k) => t === k[0] && type === k[1] && fn === k[2] && c === k[3];
  EventTarget.prototype.addEventListener = function (type, fn, o) {
    if (fn && !o?.once && !(this instanceof AbortSignal)) {
      const k = key(this, type, fn, o);
      if (!live.listeners.has(fn) || !live.listeners.get(fn).some((x) => same(x, k))) {
        live.listeners.set(fn, [...(live.listeners.get(fn) ?? []), k]);
        o?.signal?.addEventListener('abort', () => live.listeners.set(fn, (live.listeners.get(fn) ?? []).filter((x) => !same(x, k))));
      }
    }
    return add.call(this, type, fn, o);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, o) {
    const k = key(this, type, fn, o);
    live.listeners.set(fn, (live.listeners.get(fn) ?? []).filter((x) => !same(x, k)));
    return remove.call(this, type, fn, o);
  };
  // The listeners that outlive a stopped app: on a document, window, or a stream still open.
  swap.listening = () => [...live.listeners.values()].flat()
    .filter(([t]) => !(t instanceof Node) || t === document || t === document.body || t.id === 'arm' || t.closest?.('#arm'))
    .filter(([t]) => !(t instanceof EventSource && t.closed))
    // Playwright's own, on the window.
    .filter(([t, type]) => t !== window || type === 'beforeunload' || !/^(__playwright|mouse|pointer|touch|click|auxclick|dblclick|contextmenu)/.test(type)).length;
  navigator.sendBeacon = (url, body) => { swap.beacons.push([url, JSON.parse(body)]); return true; };
  Object.defineProperty(navigator, 'serviceWorker', { value: { register: () => new Promise(() => {}) } });
  const lock = Object.assign(new EventTarget(), { released: false, release() { swap.wake.releases++; } });
  Object.defineProperty(navigator, 'wakeLock', { value: {
    request: async () => { swap.wake.requests++; swap.wake.locks.push(lock); return lock; },
  } });
  window.EventSource = class extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      this.closed = false;
      swap.sources.push(this);
      queueMicrotask(() => {
        this.dispatchEvent(new Event('open'));
        // The Mac's first view, as the control stream sends it on connect (server/screens.ts).
        if (url.startsWith('/ctl/')) this.dispatchEvent(Object.assign(new Event('view'), { data: ${JSON.stringify(READY)} }));
      });
    }
    close() { this.closed = true; }
  };
  window.addEventListener('beforeunload', () => { swap.unloaded = true; });
`;

const hash = (c: string) => c.repeat(64);

// Serves www/ from disk, noting each request for the app's script (its query). Another version of the app is the
// same code under another hash; the first `broken` requests for the script get a syntax error.
async function serve(page: Page, app: string, requested: string[], broken = 0): Promise<void> {
  await page.route(`${origin}/**`, (route) => {
    const { pathname, search } = new URL(route.request().url());
    const type = FILES[pathname];
    if (!type) return route.fulfill({ status: 204 });
    if (pathname === '/remote-app.js' && requested.push(search) <= broken)
      return route.fulfill({ contentType: type, body: 'export const = ;' });
    const v = /[?&]v=([0-9a-f]{64})/.exec(search)?.[1];
    const body = readFileSync(`www${pathname}`, 'utf8').replaceAll(app, v ?? app);
    return route.fulfill({ contentType: type, body });
  });
}

// A half-written build: the first load of the app fails to parse. The loader's retry must get its own URL, as
// a module that failed stays failed for its URL, and then start the app.
async function checkRetry(browser: Browser, app: string): Promise<void> {
  const requested: string[] = [];
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.addInitScript(init);
    await serve(page, app, requested, 1);
    await page.goto(`${origin}/remote.html`);
    await page.locator('#bar').waitFor({ state: 'attached', timeout: 8000 });
    assert.equal(requested.length, 2, 'the loader tried again, once');
    assert.equal(new Set(requested).size, 2, 'each attempt has its own URL');
    assert.equal(await page.locator('#app > p').count(), 0, 'the failure message went away');
  } finally {
    await page.close();
  }
}

export async function checkRemoteSwap(browser: Browser): Promise<void> {
  const built = JSON.parse(readFileSync('www/build.json', 'utf8')) as { app: string };
  const requested: string[] = [];
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.addInitScript(init);
    await serve(page, built.app, requested);
    await page.goto(`${origin}/remote.html`);
    await page.locator('#bar').waitFor({ state: 'attached' });
    await page.locator('body[data-loading]').waitFor({ state: 'detached' });
    // The app's own timers (a frame's title after 1.5 s) run out.
    await page.waitForTimeout(2000);
    await checkNoRepeats(page, 'remote after load');
    const state = () =>
      page.evaluate<{ open: number; made: number; timers: number; listeners: number; bars: number; css: number }>(`({
        open: swap.sources.filter((s) => !s.closed).length,
        made: swap.sources.length,
        timers: swap.live.timers.size,
        listeners: swap.listening(),
        bars: document.querySelectorAll('#bar').length,
        css: document.querySelectorAll('link[href^="/remote-app.css"]').length,
      })`);
    const announce = (app: string) =>
      page.evaluate(`swap.sources.findLast((s) => s.url.startsWith('/ctl/'))
        .dispatchEvent(Object.assign(new Event('app'), { data: ${JSON.stringify(app)} }))`);
    const before = await state();
    assert.deepEqual([before.open, before.made, before.bars, before.css], [2, 2, 1, 1], 'one app: two streams');
    assert(before.listeners > 0, 'listeners are counted');
    assert.deepEqual(requested, ['?v=served&n=1'], 'the first load asks for the app as served');

    // The announced hash is the running one: nothing happens.
    await announce(built.app);
    await page.waitForTimeout(300);
    assert.deepEqual(await state(), before, 'announcing the running app changes nothing');

    for (const [i, app] of [hash('b'), hash('c')].entries()) {
      // A test page loading leaves a timer of the old app (its frame stays covered for up to 5 s).
      await page.evaluate(`swap.sources.findLast((s) => s.url.startsWith('/ctl/')).dispatchEvent(
        new MessageEvent('message', { data: JSON.stringify({ go: '/sws/index.html?r=leak' }) }))`);
      const old = await page.evaluate<number[]>('[...swap.live.timers.values()]');
      assert(old.length > 0, 'the test page left no timer to check');
      await announce(app);
      // The same announcement again, as a reconnect or a ping tick would: no second swap.
      await announce(app);
      await page.waitForFunction(`swap.sources.length === ${2 + 2 * (i + 1)}`);
      // Right away, with the old app's timer still due: it is gone, cleared by its stop.
      const left = await page.evaluate<number[]>(
        `[...swap.live.timers.values()].filter((seq) => ${JSON.stringify(old)}.includes(seq))`,
      );
      assert.deepEqual(left, [], 'a timer of the old app is still live');
      await page.waitForTimeout(2000);
      const after = await state();
      assert.deepEqual(after, { ...before, made: 2 + 2 * (i + 1) }, `swap ${i + 1} leaves nothing behind`);
      assert.equal(requested.filter((v) => v.startsWith(`?v=${app}&`)).length, 1, `${app.slice(0, 4)} imported once`);
    }
    const closed = await page.evaluate<boolean>('swap.sources.slice(0, -2).every((s) => s.closed)');
    assert(closed, 'every earlier EventSource is closed');
    const wake = await page.evaluate<{ requests: number; releases: number; same: boolean; unloaded: boolean }>(`({
      requests: swap.wake.requests,
      releases: swap.wake.releases,
      same: swap.wake.locks.length === 1,
      unloaded: !!swap.unloaded,
    })`);
    assert.deepEqual(wake, { requests: 1, releases: 0, same: true, unloaded: false }, 'the wake lock survives');
    const reports = await page.evaluate<{ shell: string; app: string }[]>(
      "swap.beacons.map(([, e]) => e).filter((e) => e.type === 'remote')",
    );
    assert.deepEqual(
      reports.map((r) => r.app),
      [built.app, hash('b'), hash('c')],
      'each app reports its own hash when its stream opens',
    );
    assert.equal(new Set(reports.map((r) => r.shell)).size, 1, 'the loader hash stays the same');
    await checkRetry(browser, built.app);
    console.log('Remote swap checks passed: 2 swaps, 1 wake lock, no reload, a failed load retried');
  } finally {
    await page.close();
  }
}
