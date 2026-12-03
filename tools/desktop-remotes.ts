import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { type Browser, webkit } from 'playwright';
import type { ControlClient } from '../server/control.ts';

async function checkWorker(browser: Browser, origin: string): Promise<void> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    // An inert document under the actual worker's scope, without loading the remote or warming a test context.
    await page.goto(`${origin}/sws/desktop-probe`, { waitUntil: 'domcontentloaded' });
    await Promise.race([
      page.evaluate(`(async () => {
        if (!navigator.serviceWorker) throw new Error('navigator.serviceWorker is unavailable');
        await navigator.serviceWorker.register('/sws/sw.js', { scope: '/sws/' });
      })()`),
      sleep(5000, undefined, { ref: false }).then(() => {
        throw new Error('Service Worker registration timed out.');
      }),
    ]);
    await page.waitForFunction(
      "navigator.serviceWorker.controller?.scriptURL === new URL('/sws/sw.js', location.href).href",
      undefined,
      { timeout: 5000 },
    );
  } catch (error) {
    throw new Error(`Desktop WebKit could not run the lab Service Worker: ${String(error)}`);
  } finally {
    await context.close();
  }
}

export async function desktopRemotes(port: number, count: number, lab: ControlClient) {
  const origin = `http://127.0.0.1:${port}`;
  const browser = await webkit.launch();
  try {
    await checkWorker(browser, origin);
    console.log(`Desktop WebKit ${browser.version()} · Service Worker ready · ${count} remotes`);
    const prefix = `desktop-${randomBytes(6).toString('hex')}`;
    const ids = Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`);
    await Promise.all(
      ids.map(async (id) => {
        const context = await browser.newContext();
        const page = await context.newPage();
        const response = await page.goto(`${origin}/sws/remote.html?id=${id}`, {
          waitUntil: 'domcontentloaded',
          timeout: 10_000,
        });
        if (!response?.ok()) throw new Error(`The desktop remote returned HTTP ${response?.status()}.`);
      }),
    );
    // Let remote beacons arrive before preflight inspects every connection, visibility and shell hash.
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const states = await lab.phone.status();
      if (ids.every((id) => states.some((p) => p.id === id && p.connected && p.screen && p.shell))) break;
      await sleep(100);
    }
    return { ids, close: () => browser.close() };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
