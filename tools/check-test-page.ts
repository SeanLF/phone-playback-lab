// Replay the Service Worker test page without media or a lab server.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { type Browser, chromium, type Page, webkit } from 'playwright';
import { rolldown } from 'rolldown';
import { parse } from 'valibot';
import { LabEvent } from '../ui/events.ts';
import { checkPill, remotePage } from './check-pill-layout.ts';
import { checkRelease, releaseFiles } from './check-release.ts';
import { checkNoRepeats, repeatProblems } from './screen-text.ts';

const origin = 'http://test-page.test';
const round = '2026-12-02-diag14';
const test = 't6-62d4c9';
// Raw sendBeacon URL/body pairs captured from 821a7f9 with this same replay and clock.
const fixture = 'tools/fixtures/test-page-beacons.json';
const reason = 'Replay stopped';

function recordedEvents() {
  return gunzipSync(readFileSync(`results/${round}/events.jsonl.gz`))
    .toString()
    .trim()
    .split('\n')
    .map((line) => parse(LabEvent, JSON.parse(line)))
    .filter(
      (e) =>
        'test' in e &&
        e.test === test &&
        ((e.type === 'debug' && e.src === 'page') ||
          e.type === 'step-start' ||
          e.type === 'startup' ||
          e.type === 'jump' ||
          e.type === 'test-done'),
    );
}

// Drive the real test site's report via measure(). The clock is fixed so the observer computes each
// recorded agoMs exactly; the observer and the site's sendBeacon serialization still run as usual.
const measure = `
  export function measure(v, { report, log }) {
    return new Promise((resolve, reject) => {
      globalThis.applyEvent = event => {
        switch (event.type) {
          case 'step-start':
            globalThis.replayNow += 1000;
            performance.mark(event.step === 'load' ? 'load' : 'jump ' + event.jump,
              { startTime: globalThis.replayNow - event.agoMs });
            break;
          case 'debug': log(event.line); break;
          case 'startup': report.start(event); break;
          case 'jump': report.seek(event); break;
          case 'test-done': resolve(); break;
          case 'test-failed': reject(new Error(event.reason)); break;
        }
      };
    });
  }
`;

const prepare = `if (location.pathname === '/sws/') {
  globalThis.beacons = [];
  navigator.sendBeacon = (url, body) => { beacons.push([url, body]); return true; };
  globalThis.replayNow = 0;
  Object.defineProperty(performance, 'now', { value: () => globalThis.replayNow });
  Object.defineProperty(navigator, 'serviceWorker', { value: {
    register: () => new Promise(resolve => {
      globalThis.beginReplay = () => resolve({ update: async () => {} });
    }),
    controller: {},
  } });
  // None of the real media backend's asynchronous events should race the recorded ones.
  Object.defineProperty(HTMLMediaElement.prototype, 'src', { set() {} });
  HTMLMediaElement.prototype.play = async () => {};
  HTMLMediaElement.prototype.load = () => {};
}`;

async function browserModule(): Promise<string> {
  const build = await rolldown({
    input: 'ui/sws-page.ts',
    platform: 'browser',
    transform: { define: { LAB_BUILD: '"report-replay"' } },
    plugins: [
      {
        name: 'replay-measure',
        resolveId: (source) => (source === './measure.ts' ? '\\0measure' : null),
        load: (id) => (id === '\\0measure' ? measure : null),
      },
    ],
  });
  try {
    const { output } = await build.generate({ format: 'esm' });
    const code = output.find((chunk) => chunk.type === 'chunk')?.code;
    assert(code);
    return code;
  } finally {
    await build.close();
  }
}

async function checkView(page: Page, text: string): Promise<void> {
  const main = page.locator('main');
  assert.deepEqual(await main.locator('*').evaluateAll((nodes) => nodes.map((node) => node.tagName)), [
    'DIV',
    'VIDEO',
    'P',
  ]);
  const state = main.locator('p[role="status"]');
  assert.equal(await state.textContent(), text);
  await checkNoRepeats(page, `test page: ${text}`);
  assert(await state.isVisible());
  assert.equal(
    await main.locator('p').evaluate((line) => line.scrollWidth === line.clientWidth),
    true,
    'the state line must fit',
  );
}

async function replay(page: Page, id: string, events: readonly LabEvent[], shot: string): Promise<string[][]> {
  await page.goto(`${origin}/sws/?r=${id}`);
  await page.waitForFunction('typeof globalThis.beginReplay === "function"');
  await checkView(page, 'Loading');
  await page.screenshot({ path: `${shot}-loading.png` });
  await page.evaluate('beginReplay()');
  await page.waitForFunction('typeof globalThis.applyEvent === "function"');
  let state = 'Loading';
  for (const [i, event] of events.entries()) {
    await page.evaluate(`applyEvent(${JSON.stringify(event)})`);
    await page.waitForFunction(`beacons.length >= ${i + 2}`);
    if (event.type === 'startup') state = 'Measuring';
    if (event.type === 'test-done') state = 'Done';
    if (event.type === 'test-failed') state = `Failed: ${reason}`;
    await checkView(page, state);
    if (event.type === 'startup') await page.screenshot({ path: `${shot}-measuring.png` });
  }
  await page.screenshot({ path: `${shot}-end.png` });
  return page.evaluate('beacons');
}

export async function checkTestPage(browser: Browser, output: string): Promise<void> {
  const expected = JSON.parse(readFileSync(fixture, 'utf8')) as { done: string[][]; failed: string[][] };
  const events = recordedEvents();
  const failure = events.find((event) => event.type === 'step-start');
  assert(failure);
  const bundle = await browserModule();
  const files: Record<string, { contentType: string; body: string }> = {
    [`${origin}/sws/`]: { contentType: 'text/html', body: readFileSync('www/sws/index.html', 'utf8') },
    [`${origin}/lab.css`]: { contentType: 'text/css', body: readFileSync('www/lab.css', 'utf8') },
    [`${origin}/sws/page.js`]: { contentType: 'text/javascript', body: bundle },
    [`${origin}/remote.html`]: remotePage(),
    [`${origin}/remote-app.css`]: { contentType: 'text/css', body: readFileSync('www/remote-app.css', 'utf8') },
    ...(await releaseFiles(origin)),
  };
  for (const width of [320, 390, 1280]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme, reducedMotion: 'reduce' });
      try {
        await page.addInitScript(prepare);
        await page.route(`${origin}/**`, (route) => {
          const url = route.request().url();
          const file = files[url.replace(/\?.*$/, '')];
          if (file) return route.fulfill(file);
          return url === `${origin}/events` ? route.fulfill({ status: 204 }) : route.abort();
        });
        const shot = join(output, `${width}-${colorScheme}`);
        const done = await replay(page, test, events, `${shot}-done`);
        const failed = await replay(
          page,
          'replay-failed',
          [failure, { type: 'test-failed', test, reason }],
          `${shot}-failed`,
        );
        assert.deepEqual(done, expected.done, `${shot}: completed test beacons changed`);
        assert.deepEqual(failed, expected.failed, `${shot}: failed test beacons changed`);
        if (width < 1280) assert.deepEqual(await checkPill(page, `${origin}/remote.html`, `${shot}-pill`), []);
        if (width === 390) assert.deepEqual(await checkRelease(page, `${origin}/release/`, `${shot}-release`), []);
      } finally {
        await page.close();
      }
    }
  }
}

if (import.meta.main) {
  const chrome = process.argv.includes('--chrome');
  const browser = chrome ? await chromium.launch({ channel: 'chrome' }) : await webkit.launch();
  try {
    await checkTestPage(browser, process.env['TEST_PAGE_OUTPUT'] ?? 'runs/test-page');
    for (const problem of new Set(repeatProblems)) console.error(problem);
    process.exitCode = repeatProblems.length ? 1 : 0;
  } finally {
    await browser.close();
  }
}
