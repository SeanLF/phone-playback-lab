import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type Browser, chromium, type Page, webkit } from 'playwright';
import { PNG } from 'pngjs';
import { checkMascots } from './check-mascots.ts';
import { checkRemoteHandoff } from './check-remote-handoff.ts';
import { checkRemoteSwap } from './check-remote-swap.ts';
import { checkRemoteViews } from './check-remote-views.ts';
import { checkRunPage } from './check-run-page.ts';
import { checkTestPage } from './check-test-page.ts';
import { checkNoRepeats, repeatProblems } from './screen-text.ts';

// Ask the OS for `count` free ports at once, so the ports handed out are all distinct. Parallel worktrees
// running this check must not fight over one fixed port.
async function freePorts(count: number): Promise<number[]> {
  const probes = Array.from({ length: count }, () => createServer());
  try {
    await Promise.all(
      probes.map(
        (probe) =>
          new Promise<void>((resolve, reject) => {
            probe.once('error', reject);
            probe.listen(0, '127.0.0.1', () => resolve());
          }),
      ),
    );
    return probes.map((probe) => (probe.address() as AddressInfo).port);
  } finally {
    await Promise.all(probes.map((probe) => new Promise<void>((resolve) => probe.close(() => resolve()))));
  }
}

const [freePort, freeCtlPort] = await freePorts(2);
const port = Number(process.env['LAB_PORT'] || freePort);
const ctlPort = Number(process.env['LAB_CTL_PORT'] || freeCtlPort);
if ([port, ctlPort].some((value) => value === 47099 || value === 47100)) {
  throw new Error('47099 and 47100 are the live lab: pick other ports.');
}
const origin = `http://127.0.0.1:${port}`;
const paths = ['/remote.html', '/run/', '/compare/', '/sws/', '/swhold/', '/stats-demo/', '/views/'];
const backgrounds = { light: '242,242,247', dark: '18,18,20' };
type Scheme = keyof typeof backgrounds;
const chrome = process.argv.includes('--chrome');
const output = join(process.env['APPEARANCE_OUTPUT'] ?? 'runs/appearance', chrome ? 'chrome' : 'webkit');
const errors: string[] = [];
const viewports = [
  { width: 390, height: 844 },
  { width: 1280, height: 900 },
];

// During a held navigation WebKit may wait for document.fonts.ready until the frame loads.
// Playwright's screenshot escape hatch lets us capture what's painted while the frame is pending.
process.env['PW_TEST_SCREENSHOT_NO_FONTS_READY'] = '1';

function check(ok: boolean, problem: string): void {
  if (!ok) errors.push(problem);
}

async function capture(page: Page, name: string): Promise<PNG> {
  return PNG.sync.read(await page.screenshot({ path: join(output, `${name}.png`), scale: 'css' }));
}

function pixel(image: PNG, x: number, y: number): string {
  const offset = 4 * (y * image.width + x);
  return image.data.subarray(offset, offset + 3).join(',');
}

// Use the gutters, clear of content, for the background even when the iframe fills the viewport.
function background(image: PNG): string {
  return [100, Math.floor(image.height / 2), image.height - 2]
    .flatMap((y) => [pixel(image, 1, y), pixel(image, image.width - 2, y)])
    .join(' / ');
}

async function fresh(page: Page, path: string, scheme: Scheme, name: string): Promise<string> {
  await page.emulateMedia({ colorScheme: scheme });
  const compare = path === '/compare/';
  const response = await page.goto(origin + path + (compare ? '?data=2026-12-02-diag14' : ''));
  if (!response?.ok()) throw new Error(`${path} returned ${response?.status()}`);
  if (path === '/run/') await page.getByRole('heading', { name: 'Ready' }).waitFor();
  if (compare) {
    await page.locator('caption').waitFor({ state: 'attached' });
    // A clipped caption has a layout box and is still exposed to screen readers.
    const clipped = await page.evaluate<boolean>(`(() => {
      const caption = document.querySelector('caption');
      const css = getComputedStyle(caption);
      return css.position === 'absolute' && css.clipPath === 'inset(50%)' &&
        css.width === '1px' && css.height === '1px' && css.overflow === 'hidden';
    })()`);
    check(clipped, `${name}: the comparison caption is visible`);
  }
  if (path === '/views/') await page.locator('table').first().waitFor();
  if (path === '/remote.html') {
    await page.locator('#view [data-slot="badge"]').waitFor();
    await page.locator('#f').waitFor();
  }
  // /views/ is a catalogue of example screens, not a screen anyone reads.
  if (scheme === 'light' && path !== '/views/') await checkNoRepeats(page, name);
  return background(await capture(page, `${name}-fresh-${scheme}`));
}

async function checkSwitch(browser: Browser, viewport: (typeof viewports)[number]): Promise<void> {
  const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
  // Reproduce an armed shell so its actual iframe is visible during the switch.
  await page.addInitScript({
    content: `if (location.pathname === '/remote.html') Object.defineProperty(navigator, 'wakeLock', {
      value: { request: async () => Object.assign(new EventTarget(), { released: false }) },
    });`,
  });
  await page
    .context()
    .route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  for (const path of paths) {
    const name = `${path.replaceAll('/', '').replace('.html', '')}-${viewport.width}`;
    const light = await fresh(page, path, 'light', name);
    // Track navigation so an incidental reload can't turn this into another fresh-load check.
    const navigated = () => errors.push(`${name}: navigated during the appearance switch`);
    page.on('framenavigated', navigated);
    await page.emulateMedia({ colorScheme: 'dark' });
    const switchedDark = background(await capture(page, `${name}-switched-dark`));
    await page.emulateMedia({ colorScheme: 'light' });
    const switchedLight = background(await capture(page, `${name}-switched-light`));
    page.off('framenavigated', navigated);
    const dark = await fresh(page, path, 'dark', name);
    for (const [scheme, reference, switched] of [
      ['light', light, switchedLight],
      ['dark', dark, switchedDark],
    ] as const) {
      check(
        reference === Array(6).fill(backgrounds[scheme]).join(' / '),
        `${name}: fresh ${scheme} background is ${reference}`,
      );
      check(switched === reference, `${name}: switched ${scheme} is ${switched}; fresh is ${reference}`);
    }
  }
  await page.close();
}

function signal() {
  let send!: () => void;
  const promise = new Promise<void>((resolve) => {
    send = resolve;
  });
  return { promise, send };
}

async function hold(page: Page, path: string) {
  const requested = signal();
  const gate = signal();
  await page.route(path, async (route) => {
    requested.send();
    await gate.promise;
    await route.continue();
  });
  return { requested: requested.promise, release: gate.send };
}

// The Mac never answers the control stream (no view comes): past the cap the skeleton must give way, so Start shows.
async function checkStuckStream(browser: Browser): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await page.route('**/ctl/events*', () => new Promise(() => {}));
  await page.goto(`${origin}/remote.html`, { waitUntil: 'commit' });
  const loading = page.locator('body[data-loading]');
  await loading.waitFor({ state: 'detached', timeout: 8000 }).catch(() => {});
  check((await loading.count()) === 0, 'stuck stream: skeleton never gave way');
  await page.close();
}

async function checkReload(browser: Browser, viewport: (typeof viewports)[number], scheme: Scheme): Promise<void> {
  const page = await browser.newPage({ viewport, colorScheme: scheme, reducedMotion: 'reduce' });
  await page.goto(`${origin}/remote.html`);
  // Make the Start fallback deterministic and let the test decide when its result is known.
  await page.addInitScript({
    content: `if (window === window.top) Object.defineProperty(navigator, 'wakeLock', {
      value: { request: () => new Promise((_, reject) => {
        document.addEventListener('appearance:release-wake', () => reject(new Error('Wake lock refused')), { once: true });
        document.documentElement.setAttribute('data-check-wake-pending', '');
      }) },
    });`,
  });
  const script = await hold(page, '**/remote-loader.js');
  const name = `reload-${scheme}-${viewport.width}`;
  const bar = page.locator('#bar');
  const placeholder = page.locator('#loading .sk');
  const start = page.getByRole('button', { name: 'Start' });
  async function sample(phase: string, pending: boolean): Promise<void> {
    const shot = `${name}-${phase}`;
    const image = await capture(page, shot);
    const edge = background(image);
    check(edge === Array(6).fill(backgrounds[scheme]).join(' / '), `${shot}: background is ${edge}`);
    if (!pending) return;
    const text = (await bar.isVisible()) ? await page.locator('#msg').textContent() : '';
    check(!text?.trim(), `${shot}: premature pill text ${JSON.stringify(text)}`);
    check(!(await start.isVisible()), `${shot}: Start appeared while loading`);
    const box = (await placeholder.isVisible()) ? await placeholder.boundingBox() : null;
    const color = box && pixel(image, Math.floor(box.x + box.width / 2), Math.floor(box.y + box.height / 2));
    check(color === (scheme === 'dark' ? '44,44,46' : '229,229,234'), `${shot}: skeleton pixel is ${color}`);
    // A flat stage should contain no iframe, Start copy, or mascot pixels below the pill.
    const stage = image.data.subarray(4 * image.width * 48);
    const rgba = [...backgrounds[scheme].split(',').map(Number), 255];
    check(
      stage.every((value, i) => value === rgba[i % 4]),
      `${shot}: stage is not empty in ${scheme} mode`,
    );
  }

  try {
    await page.reload({ waitUntil: 'commit' });
    await Promise.race([
      script.requested,
      sleep(5000, undefined, { ref: false }).then(() => {
        throw new Error(`${name}: reload never requested the loader`);
      }),
    ]);
    await placeholder.waitFor();
    await sample('01-initial', true);
    await sample('02-initial', true);
    script.release();
    await page.locator('html[data-check-wake-pending]').waitFor({ state: 'attached' });
    const releaseWake = () => page.evaluate("document.dispatchEvent(new Event('appearance:release-wake'))");
    // The Mac's first view arrives on the stream while the wake lock is still pending: the skeleton stays.
    await page.locator('#view [data-slot="badge"]').waitFor({ state: 'attached' });
    await sample('03-view-loaded', true);
    await releaseWake();
    await start.waitFor();
    await sample('04-start', false);
  } finally {
    script.release();
    await page.close();
  }
}

const server = spawn(process.execPath, ['serve.ts'], {
  env: { ...process.env, LAB_PORT: String(port), LAB_CTL_PORT: String(ctlPort) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const stopped = once(server, 'exit');
const listening = new Promise<void>((resolve) => {
  let log = '';
  server.stdout.on('data', (part: Buffer) => {
    log += part.toString();
    if (
      log.includes(`serving www/ on 127.0.0.1:${port}`) &&
      log.includes(`control routes also on 127.0.0.1:${ctlPort}`)
    ) {
      resolve();
    }
  });
});

try {
  await Promise.race([
    listening,
    stopped.then(() => {
      throw new Error('Appearance server exited during startup');
    }),
    sleep(5000, undefined, { ref: false }).then(() => {
      throw new Error('Appearance server did not start');
    }),
  ]);
  const browser = chrome ? await chromium.launch({ channel: 'chrome' }) : await webkit.launch();
  console.log(`Checking ${chrome ? 'Chrome' : 'WebKit'} ${browser.version()}`);
  try {
    await checkMascots(
      browser,
      viewports.flatMap((viewport) => (['light', 'dark'] as const).map((colorScheme) => ({ viewport, colorScheme }))),
      join(output, 'mascot'),
    );
    for (const viewport of viewports) {
      await checkSwitch(browser, viewport);
      await checkReload(browser, viewport, 'dark');
      await checkReload(browser, viewport, 'light');
    }
    await checkStuckStream(browser);
    await checkTestPage(browser, join(output, 'test-page'));
    await checkRemoteHandoff(browser, join(output, 'handoff'));
    await checkRemoteSwap(browser);
    await checkRemoteViews(browser);
    errors.push(...(await checkRunPage(browser, origin, join(output, 'run'))));
  } finally {
    await browser.close();
  }
  errors.push(...new Set(repeatProblems));
  for (const err of errors) console.error(err);
  process.exitCode = errors.length ? 1 : 0;
  console.log(`${errors.length ? `${errors.length} failures` : 'Appearance checks passed'}. Screenshots in ${output}`);
} finally {
  server.kill();
  await stopped;
}
