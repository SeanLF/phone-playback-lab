// The Mac's /run/ page on a live round, in the real built page: diag5 (one variant) and the same round with its
// tests alternating between two variants, cut while a test runs, at phone and desktop widths in both colour schemes.
// The event stream is replaced by a stub that replays recorded events; the page, its styles and its scripts are the
// served ones. Checks: one table per variant, a marker in the running test's row, the page itself never scrolls
// sideways (a wide table scrolls inside its card), and no screen says the same thing twice.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import { pageArm } from '../ui/arms.ts';
import { readStored, type Stored } from '../ui/events.ts';
import { diag5 } from '../ui/run-diag5.fixture.ts';
import { checkNoRepeats } from './screen-text.ts';

const early = 'sws/index.html?seg=2&index=early';
const recorded = readStored(diag5);

// The recorded events up to the second jump of the fourth test, shifted so the last one happened 2 s ago.
// With two variants, every other test (the first, third, fifth) runs another page.
function feed(two: boolean): Stored[] {
  const plan = recorded[0];
  if (plan?.type !== 'plan') throw new Error('diag5 is missing its plan');
  const fourth = plan.tests[3]?.test;
  const cut = recorded.findIndex((e) => e.type === 'step-start' && e.test === fourth && e.jump === 2);
  const moved = new Set(two ? plan.tests.filter((_, i) => i % 2 === 0).map((t) => t.test) : []);
  // A moved test also reports the arm its new page runs, as the test page would: labels come from it.
  const events = recorded.slice(0, cut + 1).map((e): Stored => {
    if (e.type === 'plan') return { ...e, tests: e.tests.map((t) => (moved.has(t.test) ? { ...t, page: early } : t)) };
    if ((e.type === 'startup' || e.type === 'jump') && moved.has(e.test)) return { ...e, arm: pageArm(early) };
    return e;
  });
  const last = events.at(-1);
  if (!last) throw new Error('empty feed');
  const shift = Date.now() - 2000 - Date.parse(last.at);
  return events.map((e) => ({ ...e, at: new Date(Date.parse(e.at) + shift).toISOString() }));
}

async function checkOne(page: Page, origin: string, two: boolean, shot: string, output: string): Promise<void> {
  const failures: string[] = [];
  page.on('pageerror', (e) => failures.push(e.message));
  await page.addInitScript({
    content: `window.stream = new EventTarget();
      window.EventSource = class { constructor() { return window.stream; } };`,
  });
  await page.goto(`${origin}/run/`);
  await page.evaluate(`(() => {
    window.stream.dispatchEvent(new Event('open'));
    for (const e of ${JSON.stringify(feed(two))}) {
      window.stream.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(e) }));
    }
  })()`);
  const tables = two ? 3 : 2;
  await page
    .locator('main table')
    .nth(tables - 1)
    .waitFor({ timeout: 3500 });
  assert.equal(await page.locator('main table').count(), tables, `${shot}: a table per variant and the summary`);
  assert.equal(await page.locator('main [aria-label="Measuring"]').count(), 1, `${shot}: one cell is marked`);
  const over = await page.evaluate<number>('document.documentElement.scrollWidth - window.innerWidth');
  assert.ok(over <= 0, `${shot}: the page scrolls sideways by ${over}px`);
  await checkNoRepeats(page, shot);
  await page.screenshot({ path: join(output, `${shot}.png`), fullPage: true, scale: 'css' });
  assert.deepEqual(failures, [], `${shot}: page errors`);
}

async function checkCase(browser: Browser, origin: string, output: string, c: Case): Promise<string | null> {
  const shot = `run-${c.two ? 'two' : 'one'}-${c.width}-${c.colorScheme}`;
  const viewport = { width: c.width, height: 900 };
  const page = await browser.newPage({ viewport, colorScheme: c.colorScheme, reducedMotion: 'reduce' });
  try {
    await checkOne(page, origin, c.two, shot, output);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    await page.close();
  }
}

interface Case {
  two: boolean;
  width: number;
  colorScheme: 'light' | 'dark';
}
const cases: Case[] = [false, true].flatMap((two) =>
  [390, 1280].flatMap((width) => (['light', 'dark'] as const).map((colorScheme) => ({ two, width, colorScheme }))),
);

export async function checkRunPage(browser: Browser, origin: string, output: string): Promise<string[]> {
  mkdirSync(output, { recursive: true });
  const results: (string | null)[] = [];
  for (const c of cases) results.push(await checkCase(browser, origin, output, c));
  return results.filter((r) => r !== null);
}
