import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { rolldown } from 'rolldown';
import { expect, test } from 'vitest';
import { readStored, type Stored } from '../ui/events.ts';

const chrome =
  process.env['CHROME_BIN'] ??
  ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
    existsSync,
  );
const screenshots = process.env['RUN_SCREENSHOTS'];
const port = 47999;

// Speak CDP over Chrome's private pipe. The process and its temporary profile belong to this test.
async function openChrome(binary: string) {
  const profile = await mkdtemp(join(tmpdir(), 'run-geometry-'));
  const child = spawn(binary, ['--headless', '--remote-debugging-pipe', `--user-data-dir=${profile}`], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
  });
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  type Reply = { id: number; result?: unknown; error?: { message: string } };
  const waiting = new Map<number, (reply: Reply) => void>();
  let loaded: ((sessionId?: string) => void) | undefined;
  const rejectPending = (message: string) => {
    for (const [id, deliver] of waiting) deliver({ id, error: { message } });
    waiting.clear();
  };
  child.on('error', (error) => rejectPending(error.message));
  child.on('close', () => rejectPending('Chrome exited'));
  input.on('error', (error) => rejectPending(error.message));
  let buffer = '';
  output.setEncoding('utf8').on('data', (chunk: string) => {
    const messages = (buffer + chunk).split('\0');
    buffer = messages.pop() ?? '';
    for (const message of messages) {
      const reply = JSON.parse(message) as Reply & { method?: string; sessionId?: string };
      if (reply.method === 'Page.loadEventFired') loaded?.(reply.sessionId);
      waiting.get(reply.id)?.(reply);
      waiting.delete(reply.id);
    }
  });
  let id = 0;
  function send<T = unknown>(method: string, params = {}, sessionId?: string): Promise<T> {
    return new Promise((resolve, reject) => {
      const seq = ++id;
      const timer = setTimeout(() => {
        waiting.delete(seq);
        reject(new Error(`Chrome timed out on ${method}`));
      }, 5000);
      waiting.set(seq, (reply) => {
        clearTimeout(timer);
        if (reply.error) reject(new Error(`${method}: ${reply.error.message}`));
        else resolve(reply.result as T);
      });
      input.write(`${JSON.stringify({ id: seq, method, params, sessionId })}\0`);
    });
  }
  return {
    send,
    async navigate(url: string, sessionId: string) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const load = new Promise<void>((resolve, reject) => {
        loaded = (id) => {
          if (id === sessionId) resolve();
        };
        timer = setTimeout(() => reject(new Error('Chrome did not load the fixture page')), 5000);
      });
      try {
        await Promise.all([send('Page.navigate', { url }, sessionId), load]);
      } finally {
        clearTimeout(timer);
        loaded = undefined;
      }
    },
    async close() {
      child.kill();
      await closed;
      await rm(profile, { recursive: true, force: true });
    },
  };
}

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
// The first test's variant names itself in words: a long label that must wrap or shorten, not run under the numbers.
const longPage = 'sws/index.html?seg=2&exact=1&tail=exact&index=early';

function replay(events: Stored[]) {
  const plan = events.find((event) => event.type === 'plan');
  const second = plan?.tests[1]?.test;
  const cut = events.findIndex((event) => event.type === 'step-start' && event.test === second && event.jump === 3);
  const last = events[cut];
  if (!last || !second) throw new Error('diag5 is missing the second test’s third jump');
  const feed = events.slice(0, cut + 1).map((event, i) => {
    if (event.type === 'plan') {
      return { ...event, tests: event.tests.map((t, n) => (n === 0 ? { ...t, page: longPage } : t)) };
    }
    return i === cut - 1 && event.type === 'jump' ? { ...event, stalled: true, advanceMs: null } : event;
  });
  return { feed, last, second };
}

function equalWidths(sizes: Record<string, number>, expected: number | undefined, context: string) {
  expect.soft(sizes, context).toEqual(Object.fromEntries(Object.keys(sizes).map((state) => [state, expected])));
}

test.skipIf(!chrome)(
  'the run page paints every link state with one thickness',
  async () => {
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
        const { feed, last, second } = replay(events);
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
            const context = `${width} ${scheme}`;
            const sizes = await measure();
            equalWidths(sizes, sizes['measured'], context);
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
            if (screenshots) {
              const { data } = await page<{ data: string }>('Page.captureScreenshot', { format: 'png' });
              await writeFile(join(screenshots, `run-${width}-${scheme}.png`), Buffer.from(data, 'base64'));
            }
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
  },
  30_000,
);
