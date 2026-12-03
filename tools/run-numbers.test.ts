import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { chromium, type Page } from 'playwright';
import { rolldown } from 'rolldown';
import { expect, test } from 'vitest';
import { readStored, type Stored } from '../ui/events.ts';

const recording = 'results/2026-12-02-base1/events.jsonl.gz';
const output = process.env['RUN_NUMBER_SCREENSHOTS'];
const origin = 'http://run-replay.test';
const tickMs = 250;
const playwrightChrome = existsSync(chromium.executablePath());
const chrome =
  process.env['CHROME_BIN'] ??
  (!playwrightChrome
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
      ].find(existsSync)
    : undefined);

// Browser globals used inside page.evaluate. This test compiles with the tools' Node-only types.
declare const window: {
  replayStream: EventTarget;
  setInterval: (run: () => void, delay: number) => number;
  clearInterval: () => void;
};
declare const document: {
  fonts: { ready: Promise<unknown> };
  querySelector: (selector: string) => { textContent: string | null } | null;
};
declare function requestAnimationFrame(callback: (time: number) => void): void;
declare const PerformanceObserver: {
  supportedEntryTypes: string[];
  new (
    callback: (list: PerformanceObserverEntryList) => void,
  ): Omit<PerformanceObserver, 'observe'> & {
    observe(options: { type: string }): void;
  };
};

async function loadPage(page: Page, assets: Record<string, { body: string; contentType: string }>) {
  await page.route(`${origin}/**`, (route) => {
    const asset = assets[new URL(route.request().url()).pathname];
    return route.fulfill(asset ?? { status: 404 });
  });
  await page.addInitScript(() => {
    class Source extends EventTarget {
      constructor() {
        super();
        window.replayStream = this;
      }
    }
    Object.defineProperty(window, 'EventSource', { value: Source });
  });
  await page.goto(`${origin}/run/`);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

type ShiftNode = { localName: string; getAttribute: (name: string) => string | null };
type Shift = PerformanceEntry & {
  value: number;
  hadRecentInput: boolean;
  sources: { node: ShiftNode | { parentElement: ShiftNode | null } | null }[];
};

// Keep the event order and its recorded clock. Paint once per 250 ms of recorded time, including
// intervals with no event so the page's timers tick. Observe the real browser's frame and task timing.
function schedule(events: Stored[]) {
  const first = events[0];
  const last = events.at(-1);
  if (first?.type !== 'plan' || !last) throw new Error('Recording is missing its round');
  const frames: { at: number; events: Stored[] }[] = [];
  let next = 1;
  let event = events[next];
  for (let at = Date.parse(first.at); at <= Date.parse(last.at) + tickMs; at += tickMs) {
    const batch: Stored[] = [];
    while (event && Date.parse(event.at) <= at) {
      batch.push(event);
      event = events[++next];
    }
    frames.push({ at, events: batch });
  }
  return { first, frames };
}

async function replay(page: Page, events: Stored[]) {
  return page.evaluate(async ({ first, frames }) => {
    let now = Date.parse(first.at);
    Date.now = () => now;
    Object.defineProperty(performance, 'timeOrigin', { get: () => now - performance.now() });
    let interval: { run: () => void; due: number; delay: number } | undefined;
    window.setInterval = (run: () => void, delay = 0) => {
      interval = { run, due: now + delay, delay };
      return 1;
    };
    window.clearInterval = () => {
      interval = undefined;
    };
    const send = (event: Event) => window.replayStream.dispatchEvent(event);
    const emit = (event: Stored) => send(new MessageEvent('message', { data: JSON.stringify(event) }));
    const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

    function observe<T extends PerformanceEntry>(type: string) {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) throw new Error(`Missing observer: ${type}`);
      const entries: T[] = [];
      const observer = new PerformanceObserver((list) => entries.push(...(list.getEntries() as T[])));
      observer.observe({ type });
      return () => {
        entries.push(...(observer.takeRecords() as T[]));
        observer.disconnect();
        return entries;
      };
    }

    send(new Event('open'));
    emit(first);
    await frame();
    await frame();
    const shifts = observe<Shift>('layout-shift');
    const longTasks = observe('longtask');
    const samples: { start: number; types: string[] }[] = [];
    const jumpValues = new Set<string>();
    for (const batch of frames) {
      const time = await frame();
      now = batch.at;
      if (interval && now >= interval.due) {
        interval.due += interval.delay;
        interval.run();
      }
      batch.events.forEach(emit);
      samples.push({ start: time, types: [...new Set(batch.events.map(({ type }) => type))] });
      jumpValues.add(document.querySelector('table tbody td:nth-child(4)')?.textContent ?? '');
    }
    await frame();
    await frame();
    const source = (node: Shift['sources'][number]['node']) =>
      node && 'localName' in node ? node : node?.parentElement;
    return {
      samples: samples.length,
      jumpValues: [...jumpValues].filter((value) => /^[\d,]+$/.test(value)),
      shifts: shifts()
        .filter((entry) => !entry.hadRecentInput)
        .map((entry) => ({
          value: entry.value,
          types: samples.findLast(({ start }) => start <= entry.startTime)?.types ?? [],
          sources: entry.sources.map(({ node }) => {
            const el = source(node);
            return el ? `${el.localName}.${el.getAttribute('class') ?? ''}` : null;
          }),
        })),
      tasks: longTasks().map(({ duration }) => duration),
    };
  }, schedule(events));
}

test.skipIf(!playwrightChrome && !chrome)(
  'base1 number updates cause no layout shifts or long tasks on the run page',
  async () => {
    const [html, css, viewCss, log, bundle] = await Promise.all([
      readFile('www/run/index.html', 'utf8'),
      readFile('www/lab.css', 'utf8'),
      // The build writes www/view.css too, in parallel with the tests: make the same styles here.
      promisify(execFile)('pnpm', ['exec', 'tailwindcss', '-i', 'tailwind.css']).then((r) => r.stdout),
      readFile(recording),
      rolldown({ input: 'ui/run.ts', platform: 'browser' }),
    ]);
    const {
      output: [script],
    } = await bundle.generate({ format: 'esm', minify: true });
    await bundle.close();
    if (script?.type !== 'chunk') throw new Error('Run page did not build');
    const assets = {
      '/run/': { body: html, contentType: 'text/html' },
      '/lab.css': { body: css, contentType: 'text/css' },
      '/view.css': { body: viewCss, contentType: 'text/css' },
      '/run/run.js': { body: script.code, contentType: 'text/javascript' },
    };
    // Match the default /events feed. The server only sends these two types with ?debug=1.
    const events = readStored(gunzipSync(log).toString()).filter((e) => e.type !== 'debug' && e.type !== 'request');
    const browser = await chromium.launch(chrome ? { executablePath: chrome } : {});
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await loadPage(page, assets);
      const result = await replay(page, events);
      expect(await page.getByRole('link', { name: 'Compare the results' }).count()).toBe(1);
      await page.close();
      const structure = ['test-start', 'test-done', 'test-failed', 'test-interrupted'];
      const numeric = result.shifts.filter(({ types }) => !types.some((type) => structure.includes(type)));
      if (output) {
        await mkdir(output, { recursive: true });
        await writeFile(join(output, 'measurements.json'), JSON.stringify({ round: recording, ...result }, null, 2));
        const jump = events.findIndex((event) => event.type === 'step-start' && event.step === 'jump');
        expect(jump).toBeGreaterThan(0);
        for (const width of [390, 1280]) {
          for (const colorScheme of ['light', 'dark'] as const) {
            const shot = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
            await loadPage(shot, assets);
            await replay(shot, events.slice(0, jump + 1));
            await shot.screenshot({ path: join(output, `run-${width}-${colorScheme}.png`) });
            await shot.close();
          }
        }
      }
      // Text in a right-aligned cell can move sub-pixel as its digits change; the page may not visibly jump.
      expect.soft(numeric.reduce((sum, { value }) => sum + value, 0)).toBeLessThan(0.01);
      expect.soft(result.tasks).toEqual([]);
      expect(result.jumpValues.length).toBeGreaterThan(3);
    } finally {
      await browser.close();
    }
  },
  60_000,
);
