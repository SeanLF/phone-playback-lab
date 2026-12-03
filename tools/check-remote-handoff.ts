// Hold the second test's script after the first test is on screen. Sample what the shell actually
// paints before either the next iframe or the frameless module can mount its video.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Page, Route } from 'playwright';
import { PNG } from 'pngjs';
import { screenFor } from '../server/screens.ts';
import { checkNoRepeats } from './screen-text.ts';

const origin = 'http://handoff.test';
const testPage = '/sws/index.html';
// The Mac's first view, as the control stream sends it on connect: the Ready screen.
const READY = JSON.stringify(screenFor(null, 0, 0));
const init = `
  globalThis.beacons = [];
  navigator.sendBeacon = (url, body) => { beacons.push([url, JSON.parse(body)]); return true; };
  Object.defineProperty(navigator, 'serviceWorker', { value: { register: () => new Promise(() => {}) } });
  Object.defineProperty(navigator, 'wakeLock', { value: {
    request: async () => Object.assign(new EventTarget(), { released: false })
  } });
  window.EventSource = class extends EventTarget {
    constructor(url) {
      super();
      if (url.startsWith('/ctl/')) globalThis.control = this;
      queueMicrotask(() => {
        this.dispatchEvent(new Event('open'));
        // The Mac's first view, as the control stream sends it on connect (server/screens.ts).
        if (url.startsWith('/ctl/')) this.dispatchEvent(Object.assign(new Event('view'), { data: ${JSON.stringify(READY)} }));
      });
    }
  };
`;

function fulfill(route: Route, path: string, query: string): Promise<void> {
  if (path === '/sws/remote.html') path = '/remote.html';
  const contentType = { html: 'text/html', css: 'text/css', js: 'text/javascript' }[path.split('.').at(-1) ?? ''];
  if (
    !contentType ||
    ![
      '/remote.html',
      '/view.css',
      '/lab.css',
      '/remote-app.css',
      '/remote-loader.js',
      '/remote-app.js',
      testPage,
      '/sws/page.js',
      '/sws/test.js',
    ].includes(path)
  )
    return route.fulfill({ status: 204 });
  const source = readFileSync(`www${path}`, 'utf8');
  const body =
    path === testPage && query === '?r=next' ? source.replace('src="page.js"', 'src="page.js?next"') : source;
  return route.fulfill({ contentType, body });
}

const go = (page: Page, url: string) =>
  page.evaluate(`globalThis.control.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ go: ${JSON.stringify(url)} }),
  }))`);

type Box = { x: number; y: number; width: number; height: number };

function hold() {
  let release = () => {};
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release };
}

async function paintedBox(page: Page, box: Box, shot: string): Promise<void> {
  const png = PNG.sync.read(await page.screenshot({ path: shot, scale: 'css' }));
  const rgb = (x: number, y: number) => {
    const offset = (Math.round(y) * png.width + Math.round(x)) * 4;
    return png.data.subarray(offset, offset + 3).join(',');
  };
  for (const x of [box.x + 2, box.x + box.width - 3]) {
    for (const y of [box.y + 12, box.y + box.height - 12]) {
      assert.equal(rgb(x, y), '0,0,0', `${shot}: the video box is missing at ${x},${y}`);
    }
  }
  assert.notEqual(rgb(box.x + box.width / 2, box.y - 2), '0,0,0', `${shot}: black above the box`);
  assert.notEqual(rgb(box.x + box.width / 2, box.y + box.height + 2), '0,0,0', `${shot}: black below the box`);
}

async function checkFailedHandoffs(page: Page, shot: string): Promise<void> {
  const pending = page.locator('.frame-slot[data-pending]');
  for (const failure of ['error', 'timeout']) {
    const url = `${testPage}?r=stalled-${failure}`;
    const requested = page.waitForRequest(origin + url);
    await go(page, url);
    await requested;
    assert.equal(await pending.count(), 1, `${failure}: the frame should start pending`);
    if (failure === 'error') await page.locator('#f').dispatchEvent('error');
    else await page.clock.fastForward(5000);
    assert.equal(await pending.count(), 0, `${failure}: the pending frame still covers the test`);
  }

  await go(page, `${testPage}?r=failed-import&frame=0`);
  const state = page.locator('#solo p[role="status"]');
  await state.waitFor({ timeout: 3000 });
  assert.equal(await state.textContent(), 'Failed: The test page could not load');
  assert.equal(await page.locator('#solo > main:empty').count(), 0);
  assert(
    await page.evaluate<boolean>(`beacons.some(([url, event]) => url === '/events' &&
      event.type === 'test-failed' && event.test === 'failed-import' &&
      event.reason.startsWith("Its module didn't load: "))`),
  );
  await page.screenshot({ path: shot, scale: 'css' });
}

export async function checkRemoteHandoff(browser: Browser, output: string): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme });
    const framed = hold();
    const frameless = hold();
    const stalled = hold();
    try {
      await page.addInitScript(init);
      await page.route(`${origin}/**`, async (route) => {
        const { pathname, search } = new URL(route.request().url());
        if (pathname === '/sws/page.js' && search === '?next') await framed.ready;
        if (pathname === testPage && search.startsWith('?r=stalled-')) {
          await stalled.ready;
          return route.abort();
        }
        if (pathname === '/sws/test.js' && search === '?mount=2') return route.fulfill({ status: 404 });
        if (pathname === '/sws/test.js') await frameless.ready;
        await fulfill(route, pathname, search);
      });
      await page.goto(`${origin}/sws/remote.html`);
      await page.locator('#bar').waitFor({ state: 'attached' });
      const frame = page.frameLocator('#f');
      await go(page, `${testPage}?r=first`);
      const video = frame.locator('video');
      await video.waitFor();
      await checkNoRepeats(page, `handoff framed test (${colorScheme})`);
      const box = await video.boundingBox();
      assert(box);

      const nextFramed = page.waitForRequest(`${origin}/sws/page.js?next`);
      await go(page, `${testPage}?r=next`);
      await nextFramed;
      assert.equal(await video.count(), 0);
      await paintedBox(page, box, join(output, `framed-pending-${colorScheme}.png`));
      framed.release();
      await video.waitFor();
      await page.locator('.frame-slot[data-pending]').waitFor({ state: 'detached' });
      assert.deepEqual(await video.boundingBox(), box);

      const nextFrameless = page.waitForRequest(`${origin}/sws/test.js?mount=1`);
      await go(page, `${testPage}?r=last&frame=0`);
      await nextFrameless;
      assert.equal(await page.locator('#solo video').count(), 0);
      await paintedBox(page, box, join(output, `frameless-pending-${colorScheme}.png`));
      frameless.release();
      const soloVideo = page.locator('#solo video');
      await soloVideo.waitFor();
      assert.deepEqual(await soloVideo.boundingBox(), box);
      assert.equal(await page.locator('#solo p[role="status"]').textContent(), 'Loading');
      await checkNoRepeats(page, `handoff frameless test (${colorScheme})`);
      assert(await page.locator('#bar').isVisible());
      await page.clock.install();
      await checkFailedHandoffs(page, join(output, `frameless-failed-${colorScheme}.png`));
    } finally {
      framed.release();
      frameless.release();
      stalled.release();
      await page.close();
    }
  }
}
