// Exercise the real /run/ event stream with the runner and fake remote on an ephemeral loopback port.
import assert from 'node:assert/strict';
import { rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright';
import { start, stopAll, until } from '../server/lab-harness.ts';
import type { Bank } from '../ui/results-data.ts';

interface Variant {
  viewport: { width: number; height: number };
  colorScheme: 'light' | 'dark';
}

// The test runner is typed with Node's libraries. These image properties are read in the browser.
interface ImageProperties {
  complete: boolean;
  naturalWidth: number;
  currentSrc: string;
  decode(): Promise<void>;
}

async function checkPose(page: Page, pose: string, status: string, shot: string, url: string): Promise<void> {
  const image = page.locator(`main img.mascot[src*="/brand/redpanda/${pose}-"]`);
  const pattern = new RegExp(`/brand/redpanda/${pose}-(256|512)\\.webp$`);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(pattern, async (route) => {
    await gate;
    await route.continue();
  });
  const layout = () =>
    page.locator('main, main h1, main h2, main p, main a, main .card, main img.mascot').evaluateAll((elements) =>
      elements.map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return [x, y, width, height];
      }),
    );
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await image.waitFor({ state: 'attached', timeout: 3500 });
    assert.equal(await page.locator('main img.mascot').count(), 1, shot);
    // The run page's status line says more than its first words.
    const label = page.getByText(status).first();
    await label.waitFor({ timeout: 3500 });
    await label.scrollIntoViewIfNeeded();
    assert.equal(
      await image.evaluate((el) => (el as unknown as ImageProperties).complete),
      false,
      `${shot}: image loaded before release`,
    );
    const before = await layout();
    release();
    const decoded = await image.evaluate(async (el) => {
      const img = el as unknown as ImageProperties;
      await img.decode();
      return {
        src: img.currentSrc,
        width: img.naturalWidth,
        opacity: el.ownerDocument.defaultView?.getComputedStyle(el).opacity,
      };
    });
    assert.match(decoded.src, pattern, shot);
    assert.deepEqual(await layout(), before, `${shot}: layout changed when the mascot loaded`);
    assert.ok(
      decoded.width > 0 && Number(decoded.opacity) > 0 && (await image.isVisible()),
      `${shot}: image is missing`,
    );
    assert.ok(Number(await image.getAttribute('width')) > 0, `${shot}: missing image width`);
    assert.ok(Number(await image.getAttribute('height')) > 0, `${shot}: missing image height`);
    await page.screenshot({ path: shot, scale: 'css' });
  } catch (error) {
    throw new Error(`${shot}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  } finally {
    release();
    await page.unroute(pattern);
  }
}

export async function checkMascots(browser: Browser, variants: Variant[], output: string): Promise<void> {
  const lab = await start();
  const open: Page[] = [];
  const emptyBank: Bank = { rounds: [], pools: [], findings: [] };
  try {
    // Serve the real built pages but keep the fake rounds' logs and comparison data in the harness.
    for (const path of ['brand', 'lab.css', 'view.css', 'mascot.css', 'run', 'results', 'compare']) {
      symlinkSync(resolve('www', path), join(lab.www, path));
    }
    const pages = await Promise.all(
      variants.map(async (variant) => {
        const page = await browser.newPage({ ...variant, reducedMotion: 'reduce' });
        open.push(page);
        await page.route('**/results/bank.json', (route) => route.fulfill({ json: emptyBank }));
        return { page, suffix: `${variant.viewport.width}-${variant.colorScheme}` };
      }),
    );
    async function show(name: string, pose: string, status: string, path: string): Promise<void> {
      const checks = await Promise.allSettled(
        pages.map(({ page, suffix }) =>
          checkPose(page, pose, status, join(output, `${name}-${suffix}.png`), lab.url + path),
        ),
      );
      const failures = checks.flatMap((r) => (r.status === 'rejected' ? [String(r.reason)] : []));
      assert.equal(failures.length, 0, failures.join('\n'));
    }
    await show('run-ready', 'idle', 'Ready', '/run/');
    await show('results-empty', 'idle', 'No round banked yet.', '/results/');
    await show('compare-empty', 'idle', 'No results yet.', '/compare/');

    await lab.phone();
    async function startRound(name: string, fakes: string[]) {
      await lab.ctl.round.start({
        name,
        link: 'wifi',
        pages: fakes.map((fake, i) => `sws/index.html?arm=${i + 1}&fake=${fake}`),
      });
    }
    const status = () => lab.ctl.round.status({});
    await startRound('appearance-live', ['600', 'hang']);
    try {
      await until(status, (s) => s.round?.running[0]?.page.includes('fake=hang') === true);
      await show('run-testing', 'measuring', 'Testing', '/run/');
    } finally {
      await lab.ctl.round.abort({});
      await until(status, (s) => s.last?.outcome === 'aborted');
    }

    await startRound('appearance-done', ['600']);
    await until(status, (s) => s.last?.outcome === 'done');
    await show('run-done', 'cheer', 'Round done', '/run/');
    await startRound('appearance-failed', ['fail']);
    await until(status, (s) => s.last?.name === 'appearance-failed');
    await show('run-failed', 'worried', 'Round done', '/run/');
  } finally {
    await Promise.all(open.map((page) => page.close()));
    stopAll();
    rmSync(lab.dir, { recursive: true, force: true });
  }
}
