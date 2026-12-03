import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { rolldown } from 'rolldown';
import { expect, test } from 'vitest';
import { readStored, type Stored } from '../ui/events.ts';
import { openChrome } from './chrome-pipe.ts';

const chrome =
  process.env['CHROME_BIN'] ??
  ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
    existsSync,
  );
const screenshots = process.env['RUN_SCREENSHOTS'];
const port = 47999;

async function fixturePage() {
  const [html, css, fixture, bundle] = await Promise.all([
    readFile('www/run/index.html'),
    readFile('www/lab.css'),
    readFile('ui/run-diag5.fixture.ts', 'utf8'),
    rolldown({ input: 'ui/run.ts', platform: 'browser' }),
  ]);
  const {
    output: [script],
  } = await bundle.generate({ format: 'esm' });
  await bundle.close();
  if (script?.type !== 'chunk') throw new Error('Run page did not build');
  const events = readStored(fixture);
  const server = createServer((req, res) => {
    if (req.url === '/run/') res.writeHead(200, { 'content-type': 'text/html' }).end(html);
    else if (req.url === '/lab.css') res.writeHead(200, { 'content-type': 'text/css' }).end(css);
    else if (req.url === '/run/run.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(script.code);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return { server, events };
}

// Keep the recorded first test. In the second, make jump 2 stall and pause at jump 3.
// Shift the timestamps together so the real animation has drawn a partial fill when sampled.
// With two variants the first test's variant differs by a part that must stay readable, not run under the numbers;
// with one (the recorded round) its full label shows.
const earlyPage = 'sws/index.html?seg=2&index=early';

function replay(events: Stored[], twoVariants: boolean) {
  const plan = events.find((event) => event.type === 'plan');
  const second = plan?.tests[1]?.test;
  const cut = events.findIndex((event) => event.type === 'step-start' && event.test === second && event.jump === 3);
  const last = events[cut];
  if (!last || !second) throw new Error('diag5 is missing the second test’s third jump');
  const feed = events.slice(0, cut + 1).map((event, i) => {
    if (event.type === 'plan') {
      return { ...event, tests: event.tests.map((t, n) => (n === 0 && twoVariants ? { ...t, page: earlyPage } : t)) };
    }
    return i === cut - 1 && event.type === 'jump' ? { ...event, stalled: true, advanceMs: null } : event;
  });
  return { feed, last, second };
}

function equalWidths(sizes: Record<string, number>, expected: number | undefined, context: string) {
  expect.soft(sizes, context).toEqual(Object.fromEntries(Object.keys(sizes).map((state) => [state, expected])));
}

// The text each station shows (not its <title>).
const stationNames = (evaluate: <T>(expression: string) => Promise<T>) =>
  evaluate<string[]>(
    `[...document.querySelectorAll('.station text.name')].map((n) => [...n.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join(''))`,
  );

// The distinct part shows whole, with no ellipsis; the full label is the station's title.
async function expectNames(evaluate: <T>(expression: string) => Promise<T>, twoVariants: boolean, context: string) {
  const [first, second] = await stationNames(evaluate);
  expect.soft(first, context).toBe(twoVariants ? 'Test 1 · Index early' : 'Test 1 · Safari');
  // A "Without ..." name on a row with results can still be cut at 390 px (open question, see the commit).
  expect.soft(second, context).toMatch(twoVariants ? /^Test 2 · Without/ : /^Test 2 · Safari$/);
}

async function shoot(page: <T = unknown>(method: string, params?: object) => Promise<T>, name: string) {
  if (!screenshots) return;
  const { data } = await page<{ data: string }>('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(screenshots, name), Buffer.from(data, 'base64'));
}

async function geometryCase(twoVariants: boolean) {
  if (!chrome) throw new Error('Set CHROME_BIN to a Chrome or Chromium executable');
  const { server, events } = await fixturePage();
  try {
    const browser = await openChrome(chrome);
    try {
      const { targetId } = await browser.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await browser.send<{ sessionId: string }>('Target.attachToTarget', {
        targetId,
        flatten: true,
      });
      const page = <T = unknown>(method: string, params = {}) => browser.send<T>(method, params, sessionId);
      await page('Page.enable');
      const evaluate = async <T>(expression: string): Promise<T> => {
        const result = await page<{ exceptionDetails?: unknown; result: { value: T } }>('Runtime.evaluate', {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
        return result.result.value;
      };
      await page('Page.addScriptToEvaluateOnNewDocument', {
        source: `
        const stream = new EventTarget();
        window.EventSource = class { constructor() { return stream; } };
        window.emitRunEvent = (event) => stream.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
      `,
      });
      const { feed, last, second } = replay(events, twoVariants);
      for (const width of [390, 1280]) {
        for (const scheme of ['light', 'dark']) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await page('Emulation.setEmulatedMedia', {
            features: [
              { name: 'prefers-color-scheme', value: scheme },
              { name: 'prefers-reduced-motion', value: 'no-preference' },
            ],
          });
          await browser.navigate(`http://127.0.0.1:${port}/run/`, sessionId);
          await evaluate(`(async () => {
            const shift = Date.now() - 2000 - Date.parse(${JSON.stringify(last.at)});
            for (const event of ${JSON.stringify(feed)}) {
              event.at = new Date(Date.parse(event.at) + shift).toISOString();
              window.emitRunEvent(event);
            }
            await new Promise(requestAnimationFrame);
          })()`);
          const measure = async () =>
            evaluate<Record<string, number>>(`(() => {
            const element = (selector) => {
              const found = document.querySelector(selector);
              if (!found) throw new Error('Missing ' + selector);
              return found;
            };
            const stroke = (el) => {
              const { a, b } = el.getScreenCTM();
              return parseFloat(getComputedStyle(el).strokeWidth) * Math.hypot(a, b);
            };
            return {
              measured: stroke(element('.fill.on[data-link="${second}#1"]')),
              measuring: stroke(element('.fill.creep[data-link="${second}#3"]')),
              failed: stroke(element('.fill[data-link="${second}#2"]')),
              station: stroke(element('.fill[data-link="${second}>"]')),
              track: stroke(element('.link')),
              activeRing: stroke(element('.active-ring')),
              measuredStop: stroke(element('.stop.made .dot')),
              measuringStop: stroke(element('.stop.next .dot')),
              failedStop: stroke(element('.stop.failed .dot')),
              header: element('.head .bar').getBoundingClientRect().height,
              headerFill: element('.head .bar i').getBoundingClientRect().height,
            };
          })()`);
          const context = `${twoVariants ? 'two variants' : 'one variant'} ${width} ${scheme}`;
          const sizes = await measure();
          equalWidths(sizes, sizes['measured'], context);
          await expectNames(evaluate, twoVariants, context);
          // No label may meet a number of its own row (station or stop). Screen boxes: CSS translate moves values.
          const overlapping = () =>
            evaluate<string[]>(`(() => {
              const box = (el) => el.getBoundingClientRect();
              const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
              const shown = (els) => els.filter((el) => box(el).width > 0);
              const found = [];
              for (const row of document.querySelectorAll('.metro g[data-id]')) {
                const numbers = shown([...row.querySelectorAll('text.num')]);
                for (const label of shown([...row.querySelectorAll('text.name, text.sub, text.stop-name')])) {
                  for (const number of numbers) if (hit(box(label), box(number))) found.push(label.textContent + ' / ' + number.textContent);
                }
              }
              return found;
            })()`);
          expect.soft(await overlapping(), context).toEqual([]);
          const paints = await evaluate<{ color: string; opacity: number; progress: number }[]>(`[
              ...document.querySelectorAll('path.fill[data-link="${second}#1"], path.fill[data-link="${second}#2"], path.fill[data-link="${second}#3"]')
            ].map((path) => {
              const { stroke, strokeDasharray, opacity } = getComputedStyle(path);
              return { color: stroke, opacity: Number(opacity), progress: parseFloat(strokeDasharray) / path.getTotalLength() };
            })`);
          expect
            .soft(
              paints.map(({ opacity }) => opacity),
              context,
            )
            .toEqual([1, 1, 1]);
          expect.soft(new Set(paints.map(({ color }) => color)).size, context).toBe(3);
          expect
            .soft(
              paints.map(({ progress }) => progress),
              context,
            )
            .toEqual([1, 1, expect.any(Number)]);
          expect.soft(paints[2]?.progress, context).toBeGreaterThan(0.4);
          expect.soft(paints[2]?.progress, context).toBeLessThan(1);
          await shoot(page, `run-${twoVariants ? 'two' : 'diag5'}-${width}-${scheme}.png`);
          await evaluate(`document.documentElement.style.setProperty('--line-width', '3px')`);
          equalWidths(await measure(), 3, `${context}, width override`);
          // A terminal failure also paints the failed segment when the user opens its station again.
          const stopped = await evaluate(`(() => {
              window.emitRunEvent({ type: 'test-failed', test: '${second}', reason: 'Fixture timeout', at: new Date().toISOString() });
              document.querySelector('.station.failed[data-id="${second}"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
              const path = document.querySelector('.fill.stopped[data-link="${second}#3"]');
              const { stroke, strokeWidth, strokeDasharray, opacity } = getComputedStyle(path);
              return { stroke, strokeWidth, opacity, full: parseFloat(strokeDasharray) === path.getTotalLength() };
            })()`);
          expect
            .soft(stopped, context)
            .toEqual({ stroke: paints[1]?.color, strokeWidth: '3px', opacity: '1', full: true });
          // Names are shortened again when the page is resized in place, not only on load.
          const other = width === 390 ? 1280 : 390;
          await page('Emulation.setDeviceMetricsOverride', {
            width: other,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
          expect.soft(await overlapping(), `${context}, resized to ${other}`).toEqual([]);
        }
      }
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test.skipIf(!chrome)(
  'the run page paints every link state with one thickness, two variants',
  () => geometryCase(true),
  30_000,
);
test.skipIf(!chrome)(
  'the run page paints every link state with one thickness, one variant',
  () => geometryCase(false),
  30_000,
);
