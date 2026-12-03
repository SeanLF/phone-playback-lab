// A test page's end (#39): after its last report the page blanks the player's box, then frees the video, so
// the emptied player (00:00 / 00:00) never shows. Runs the Service Worker test page as built
// (ui/sws-page.ts) with two stand-ins, since CI has no media: measure() reports a first picture and no jumps
// once the check calls endTest(), and navigator.serviceWorker answers at once. The page's own code does
// everything else: the report, the player status, the release.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Page } from 'playwright';
import { rolldown } from 'rolldown';

const MEASURE = `export async function measure(v, { arm, report }) {
  await new Promise((resolve) => { globalThis.endTest = resolve; });
  report.start({ type: 'startup', arm, firstFrameMs: 400, clock: 'presented', duration: 70, jumps: [] });
}`;
const SERVICE_WORKER = `if (location.pathname.startsWith('/release/'))
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
    register: async () => ({ update: async () => {} }), controller: {}, addEventListener() {} } });`;

// The page at /release/ and its script, for the check's own routes.
export async function releaseFiles(origin: string): Promise<Record<string, { contentType: string; body: string }>> {
  const build = await rolldown({
    input: 'ui/sws-page.ts',
    platform: 'browser',
    transform: { define: { LAB_BUILD: '"release-check"' } },
    plugins: [
      {
        name: 'stand-in-measure',
        resolveId: (source) => (source === './measure.ts' ? '\0measure' : null),
        load: (id) => (id === '\0measure' ? MEASURE : null),
      },
    ],
  });
  try {
    const { output } = await build.generate({ format: 'esm' });
    const code = output.find((chunk) => chunk.type === 'chunk')?.code;
    assert(code);
    return {
      [`${origin}/release/`]: { contentType: 'text/html', body: readFileSync('www/sws/index.html', 'utf8') },
      [`${origin}/release/page.js`]: { contentType: 'text/javascript', body: code },
    };
  } finally {
    await build.close();
  }
}

// Ends a test and checks its player: video hidden, the same black box in the same place.
export async function checkRelease(page: Page, url: string, shot: string): Promise<string[]> {
  await page.addInitScript(SERVICE_WORKER);
  await page.goto(url);
  await page.waitForFunction('typeof globalThis.endTest === "function"');
  const before = await page.locator('.player').boundingBox();
  const black = await page.evaluate<string>(
    "getComputedStyle(document.querySelector('.player video')).backgroundColor",
  );
  await page.evaluate('endTest()');
  const released = await page
    .locator('.player.released')
    .waitFor({ timeout: 3000 })
    .then(() => true)
    .catch(() => false);
  await page.screenshot({ path: `${shot}.png`, fullPage: true });
  const after = await page.locator('.player').boundingBox();
  const hidden = await page.evaluate<string>("getComputedStyle(document.querySelector('.player video')).visibility");
  const background = await page.evaluate<string>("getComputedStyle(document.querySelector('.player')).backgroundColor");
  return [
    ...(released ? [] : [`${shot}: the player wasn't blanked when the test ended`]),
    ...(hidden === 'hidden' ? [] : [`${shot}: the freed video is visible`]),
    ...(background === black && black === 'rgb(0, 0, 0)' ? [] : [`${shot}: the blanked box isn't the video's black`]),
    ...(JSON.stringify(before) === JSON.stringify(after) ? [] : [`${shot}: the player's box changed size`]),
  ];
}
