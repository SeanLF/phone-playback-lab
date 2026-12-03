// Replay banked results through the test page's report, with no video requests or lab server.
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

const round = '2026-12-02-diag14';
const origin = 'http://report.test';
const results = ['step-start', 'startup', 'jump', 'test-done'];

function recordedTests() {
  const log = gunzipSync(readFileSync(`results/${round}/events.jsonl.gz`)).toString();
  const events = log
    .trim()
    .split('\n')
    .map((line) => parse(LabEvent, JSON.parse(line)));
  // Test 1 has a new maximum midway through. Test 6 has late landings and missing frames.
  return ['t1-d295ff', 't6-62d4c9'].map((id) => {
    const steps = events.filter((event) => 'test' in event && event.test === id && results.includes(event.type));
    const startup = steps.find((event) => event.type === 'startup');
    assert(startup && steps.at(-1)?.type === 'test-done');
    assert.equal(steps.filter((event) => event.type === 'jump').length, startup.jumps.length);
    return { id, steps, seeks: startup.jumps };
  });
}

async function browserModule() {
  const build = await rolldown({
    input: 'ui/report.ts',
    platform: 'browser',
    transform: { define: { LAB_BUILD: '"report-replay"' } },
  });
  try {
    const { output } = await build.generate({ format: 'esm' });
    return output.find((chunk) => chunk.type === 'chunk')?.code;
  } finally {
    await build.close();
  }
}

const driver = `
  import { createReport } from '/report.js';
  const main = document.querySelector('main');
  const video = document.createElement('video');
  video.controls = true;
  main.append(video);
  const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  globalThis.mountReport = (seeks, id) => {
    const report = createReport(seeks, id, main);
    globalThis.applyEvent = async event => {
      switch (event.type) {
        case 'step-start':
          performance.mark(event.step === 'load' ? 'load' : 'jump ' + event.jump);
          break;
        case 'startup': report.start(event); break;
        case 'jump': report.seek(event); break;
        case 'test-done': report.done(); break;
      }
      await settle();
    };
    return settle();
  };
  const shifts = [];
  const supported = PerformanceObserver.supportedEntryTypes.includes('layout-shift');
  const collect = entries => shifts.push(...entries.filter(entry => !entry.hadRecentInput).map(entry => entry.value));
  const observer = supported ? new PerformanceObserver(list => collect(list.getEntries())) : null;
  observer?.observe({ type: 'layout-shift' });
  const boxes = selector => Array.from(document.querySelectorAll(selector), element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return [x, y, width, height];
  });
  globalThis.snapshot = () => {
    if (observer) collect(observer.takeRecords());
    return {
      rows: boxes('.steps tr'),
      tiles: boxes('.tiles > div'),
      details: boxes('details')[0],
      bars: boxes('.steps .made .bar').map(box => box[2]),
      shifts: supported ? shifts.splice(0) : null,
    };
  };
`;

type Snapshot = {
  rows: number[][];
  tiles: number[][];
  details: number[];
  bars: number[];
  shifts: number[] | null;
};

function distance(before: number[][], after: number[][]): number {
  assert.equal(after.length, before.length);
  return Math.max(
    0,
    ...before.flatMap((box, i) =>
      box.map((value, j) => {
        const next = after[i]?.[j];
        assert(next !== undefined);
        return Math.abs(value - next);
      }),
    ),
  );
}

async function replay(
  page: Page,
  { id, steps, seeks }: ReturnType<typeof recordedTests>[number],
  shot: string,
): Promise<string[]> {
  await page.goto(`${origin}/sws/`);
  await page.evaluate(`mountReport(${JSON.stringify(seeks)}, ${JSON.stringify(id)})`);
  await page.screenshot({ path: `${shot}-pending.png`, fullPage: true });
  let prev = await page.evaluate<Snapshot>('snapshot()');
  assert.equal(prev.rows.length, seeks.length + 1);
  assert.equal(prev.tiles.length, 3);
  const peak = { rows: 0, tiles: 0, details: 0, bars: 0 };
  let moves = 0;
  let nativeCount = 0;
  let nativeSum = 0;
  let first = true;
  for (const event of steps) {
    await page.evaluate(`applyEvent(${JSON.stringify(event)})`);
    if (event.type === 'step-start') await page.locator('.steps .measuring .elapsed').waitFor();
    const next = await page.evaluate<Snapshot>('snapshot()');
    const delta = {
      rows: distance(prev.rows, next.rows),
      tiles: distance(prev.tiles, next.tiles),
      details: distance([prev.details], [next.details]),
      bars: distance([prev.bars], [next.bars.slice(0, prev.bars.length)]),
    };
    for (const key of ['rows', 'tiles', 'details', 'bars'] as const) peak[key] = Math.max(peak[key], delta[key]);
    if (Object.values(delta).some((value) => value > 0)) moves++;
    nativeCount += next.shifts?.length ?? 0;
    nativeSum += next.shifts?.reduce((sum, value) => sum + value, 0) ?? 0;
    prev = next;
    if (event.type === 'step-start' && first) {
      await page.screenshot({ path: `${shot}-measuring.png`, fullPage: true });
      first = false;
    }
  }
  assert.equal(prev.bars.length, seeks.length + 1);
  await page.screenshot({ path: `${shot}-done.png`, fullPage: true });
  const native = prev.shifts === null ? 'unsupported' : `${nativeCount} entries, sum ${nativeSum.toFixed(6)}`;
  console.log(
    `${shot}: ${moves}/${steps.length} updates changed geometry; peak px ${JSON.stringify(peak)}; layout-shift ${native}`,
  );
  return moves || nativeCount ? [`${shot}: report moved during replay`] : [];
}

// Bars shown in rows that have no result yet: a placeholder must not read as a value.
const placeholderBars = `Array.from(document.querySelectorAll('.steps tr:not(.made) .bar')).filter(bar =>
  getComputedStyle(bar).visibility !== 'hidden' && bar.getBoundingClientRect().width > 0).length`;

async function checkStates(page: Page): Promise<void> {
  // The video ends before the middle requested jump. Give the last jump a value above the scale.
  await page.goto(`${origin}/sws/`);
  await page.evaluate('mountReport([10, 90, 20], "report-states")');
  const pending = await page.evaluate<Snapshot>('snapshot()');
  if (page.context().browser()?.browserType().name() === 'chromium') assert(pending.shifts !== null);
  assert.equal(await page.locator('.tiles .sk').count(), 3);
  assert.equal(await page.locator('.steps .waiting .bar').count(), 4);
  assert.equal(await page.locator('.steps .waiting td .sk').count(), 4);
  assert.equal(
    await page
      .locator('.steps .waiting .note')
      .allTextContents()
      .then((notes) => notes.join('')),
    '',
  );
  assert.equal(await page.evaluate(placeholderBars), 0, 'pending rows show a bar');
  for (const selector of ['.tiles .sk', '.steps .waiting .bar']) {
    assert.equal(
      await page.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).animationName`),
      'none',
    );
  }

  // No number frozen near 0 ms: blank 150 ms into a step (timed in the page), counting later.
  const early = await page.evaluate(`(async () => {
    performance.mark('load');
    await new Promise(resolve => setTimeout(resolve, 150));
    return document.querySelector('.steps .measuring .elapsed')?.textContent;
  })()`);
  assert.equal(early, '', 'the clock shows a number 150 ms into a step');
  const measuring = page.locator('.steps .measuring');
  assert.equal(await measuring.locator('.note').textContent(), 'Measuring…');
  assert.equal(
    await page.evaluate("getComputedStyle(document.querySelector('.steps .measuring .track')).animationName"),
    'none',
  );
  assert.equal(await page.evaluate(placeholderBars), 0, 'the measuring row shows a bar');
  await page.waitForTimeout(700);
  assert.match((await measuring.locator('.elapsed').textContent()) ?? '', /^\d+ ms$/);

  await page.evaluate(`applyEvent({ type: 'startup', arm: 'sws2', clock: 'presented',
    firstFrameMs: 400, duration: 70, jumps: [10, 20] })`);
  assert.equal(await page.locator('.tiles .sk').count(), 2);
  assert.equal(await page.locator('.steps .unmeasured td').textContent(), 'Not measured');
  await page.evaluate('applyEvent({ type: "jump", to: 10, landed: 10, ms: 2_000 })');
  assert.equal(await page.locator('.steps .bar[data-capped]').count(), 0);
  await page.evaluate('applyEvent({ type: "jump", to: 20, landed: 22, ms: 3_408 })');
  const capped = page.locator('.steps .made').last();
  assert.equal(await capped.locator('td').textContent(), '3,408 ms');
  assert.equal(await capped.locator('.note').textContent(), 'Landed at 0:22');
  assert.equal(await capped.locator('.bar[data-capped]').count(), 1);
  const bar = await capped.locator('.bar').boundingBox();
  const track = await capped.locator('.track').boundingBox();
  assert(bar && track);
  assert.equal(bar.width, track.width);
  assert.equal(await page.locator('.tiles .sk').count(), 0);
  const done = await page.evaluate<Snapshot>('snapshot()');
  assert.deepEqual(done.rows, pending.rows);
  assert.deepEqual(done.tiles, pending.tiles);
  assert.deepEqual(done.details, pending.details);
}

// A load and a jump with no frame seen: every value shows whole (not ellipsised, not cut off) and the rows
// and tiles keep the heights they had while pending.
async function checkNoFrame(page: Page, shot: string): Promise<string[]> {
  await page.goto(`${origin}/sws/`);
  await page.evaluate('mountReport([10, 20], "report-no-frame")');
  const pending = await page.evaluate<Snapshot>('snapshot()');
  await page.evaluate(`applyEvent({ type: 'startup', arm: 'sws2', clock: 'presented',
    firstFrameMs: null, duration: 70, jumps: [10, 20] })`);
  await page.evaluate('applyEvent({ type: "jump", to: 10, landed: 10, ms: null })');
  await page.evaluate('applyEvent({ type: "jump", to: 20, landed: 20, ms: 3_408 })');
  await page.screenshot({ path: `${shot}.png`, fullPage: true });
  const done = await page.evaluate<Snapshot>('snapshot()');
  const cut = await page.evaluate(`Array.from(document.querySelectorAll('.tiles dd, .steps td'), el =>
    el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight ? el.textContent : null).filter(Boolean)`);
  const heights = (s: Snapshot) => [...s.rows, ...s.tiles].map((box) => box[3] ?? 0);
  return [
    ...(cut as string[]).map((text) => `${shot}: "${text}" doesn't fit`),
    ...(distance([heights(pending)], [heights(done)]) > 0 ? [`${shot}: a row or tile changed height`] : []),
  ];
}

export async function checkReportLayout(browser: Browser, output: string): Promise<string[]> {
  const tests = recordedTests();
  const bundle = await browserModule();
  assert(bundle);
  const files: Record<string, { contentType: string; body: string }> = {
    [`${origin}/sws/`]: { contentType: 'text/html', body: readFileSync('www/sws/index.html', 'utf8') },
    [`${origin}/lab.css`]: { contentType: 'text/css', body: readFileSync('www/lab.css', 'utf8') },
    [`${origin}/sws/page.js`]: { contentType: 'text/javascript', body: driver },
    [`${origin}/report.js`]: { contentType: 'text/javascript', body: bundle },
    [`${origin}/remote.html`]: remotePage(),
    ...(await releaseFiles(origin)),
  };
  // One width and scheme. Phone widths: values that saw no frame. The replays run at 390 and 1280.
  const check = async (page: Page, width: number, colorScheme: string): Promise<string[]> => {
    const shot = (name: string) => join(output, `${name}-${width}-${colorScheme}`);
    await page.route('**/*', (route) => {
      const url = route.request().url();
      const file = files[url];
      if (file) return route.fulfill(file);
      return url === `${origin}/events` ? route.fulfill({ status: 204 }) : route.abort();
    });
    const errors = width < 1280 ? await checkNoFrame(page, shot('no-frame')) : [];
    if (width < 1280) errors.push(...(await checkPill(page, `${origin}/remote.html`, shot('pill'))));
    if (width > 320) for (const test of tests) errors.push(...(await replay(page, test, shot(`${round}-${test.id}`))));
    if (width === 390 && colorScheme === 'light') await checkStates(page);
    if (width === 390) errors.push(...(await checkRelease(page, `${origin}/release/`, shot('release'))));
    return errors;
  };
  const errors: string[] = [];
  for (const width of [320, 390, 1280]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme, reducedMotion: 'reduce' });
      try {
        errors.push(...(await check(page, width, colorScheme)));
      } finally {
        await page.close();
      }
    }
  }
  return errors;
}

if (import.meta.main) {
  const chrome = process.argv.includes('--chrome');
  const browser = chrome ? await chromium.launch({ channel: 'chrome' }) : await webkit.launch();
  try {
    console.log(`Checking ${chrome ? 'Chrome' : 'WebKit'} ${browser.version()}`);
    const output = join(process.env['REPORT_LAYOUT_OUTPUT'] ?? 'runs/report-layout', chrome ? 'chrome' : 'webkit');
    const errors = await checkReportLayout(browser, output);
    for (const error of errors) console.error(error);
    process.exitCode = Number(errors.length > 0);
  } finally {
    await browser.close();
  }
}
