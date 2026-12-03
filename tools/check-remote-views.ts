// The remote shows the screens the Mac describes (server/screens.ts, the control stream's `view` event), in
// headless WebKit with www/ built (files served from disk, the streams stubbed). For a fake round at each
// stage, the real screenFor's view goes to the remote, and what it draws must be the words and the panda
// the phone showed before views: the pill and the pose. The screen has no line under the panda. A view that is malformed or over 64 KB leaves
// the last screen up and sends a debug line to the Mac. Losing the stream shows the offline screen, and
// the stream's return the last good one.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Browser, Page } from 'playwright';
import { screenFor } from '../server/screens.ts';
import type { LabEvent, Stored } from '../ui/events.ts';
import { reduce } from '../ui/round.ts';
import { MAX_VIEW_BYTES } from '../ui/view-spec.ts';
import { checkNoRepeats } from './screen-text.ts';

const origin = 'http://views.test';
const TYPES: Record<string, string> = { html: 'text/html', css: 'text/css', js: 'text/javascript' };

// Page side: the control stream is a stub the check sends events through; beacons are kept.
const init = `
  globalThis.sent = { beacons: [], control: null };
  navigator.sendBeacon = (url, body) => { sent.beacons.push(JSON.parse(body)); return true; };
  Object.defineProperty(navigator, 'serviceWorker', { value: { register: () => new Promise(() => {}) } });
  Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => Object.assign(new EventTarget(), { released: false }) } });
  window.EventSource = class extends EventTarget {
    constructor(url) {
      super();
      if (url.startsWith('/ctl/')) sent.control = this;
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    close() {}
  };
`;

const T0 = Date.parse('2026-12-02T18:00:00.000Z');
const plan: LabEvent = {
  type: 'plan',
  round: 'r',
  label: 'R',
  tests: ['a', 'b', 'c'].map((test) => ({ test, page: 'sws/index.html', label: '' })),
};
const startup = (test: string): LabEvent => ({
  type: 'startup',
  test,
  arm: 'sws',
  firstFrameMs: 900,
  clock: 'presented',
  duration: 9,
  jumps: [1],
});
const jump = (test: string): LabEvent => ({
  type: 'jump',
  test,
  arm: 'sws',
  to: 1,
  ms: 500,
  advanceMs: 600,
  landed: 1,
  stalled: false,
  clock: 'presented',
  wasPaused: false,
  dropped: 0,
});
const fold = (events: LabEvent[]) =>
  events.map((e, i): Stored => ({ ...e, at: new Date(T0 + i * 1000).toISOString() })).reduce(reduce, null);

// Rounds as they are at each stage, with what the phone showed for them before views: the pill's words
// (ui/pill.ts) and the panda (ui/mood.ts).
const whole = (fail: boolean): LabEvent[] => [
  plan,
  ...['a', 'b', 'c'].flatMap((t): LabEvent[] => [
    { type: 'test-start', test: t },
    startup(t),
    ...(fail && t === 'b'
      ? [{ type: 'test-failed', test: t, reason: 'x' } as const]
      : [jump(t), { type: 'test-done', test: t } as const]),
  ]),
];
const STAGES: { name: string; round: LabEvent[] | null; pill: string; pose: string }[] = [
  { name: 'ready', round: null, pill: 'Ready', pose: 'idle' },
  {
    name: 'testing',
    round: [
      plan,
      { type: 'test-start', test: 'a' },
      { type: 'test-done', test: 'a' },
      { type: 'test-start', test: 'b' },
      startup('b'),
    ],
    pill: 'Test 2 of 3 · Jump 1 of 1',
    pose: 'measuring',
  },
  { name: 'done', round: whole(false), pill: 'Round done · 3 tests', pose: 'cheer' },
  { name: 'failed', round: whole(true), pill: 'Round done · 1 failed', pose: 'worried' },
];

async function shows(page: Page): Promise<{ pill: string; pose: string }> {
  return page.evaluate(`(() => {
    const view = document.querySelector('#view');
    return {
      pill: view.querySelector('[data-slot="badge"]')?.textContent.trim(),
      pose: /redpanda\\/(\\w+)-/.exec(view.querySelector('img')?.getAttribute('src') ?? '')?.[1],
    };
  })()`);
}

const view = (page: Page, data: string) =>
  page.evaluate(`sent.control.dispatchEvent(Object.assign(new Event('view'), { data: ${JSON.stringify(data)} }))`);
const refusals = (page: Page) =>
  page.evaluate<string[]>(
    "sent.beacons.filter((e) => e.type === 'debug' && e.line.startsWith('view refused')).map((e) => e.line)",
  );

export async function checkRemoteViews(browser: Browser): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    await page.addInitScript(init);
    await page.route(`${origin}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      const type = TYPES[pathname.split('.').at(-1) ?? ''];
      if (!type || pathname === '/sws/remote.html') return route.fulfill({ status: 204 });
      return route.fulfill({ contentType: type, body: readFileSync(`www${pathname}`, 'utf8') });
    });
    await page.goto(`${origin}/remote.html`);
    await page.locator('#bar').waitFor({ state: 'attached' });
    // The stream opened but the Mac has sent no screen yet: nothing is drawn.
    assert.equal(await page.locator('#view > *').count(), 0, 'a screen before the Mac sent one');

    for (const s of STAGES) {
      await view(page, JSON.stringify(screenFor(s.round && fold(s.round), T0 + 60_000, T0)));
      assert.deepEqual(await shows(page), { pill: s.pill, pose: s.pose }, `${s.name}: the screen`);
      await checkNoRepeats(page, `remote ${s.name}`);
    }
    // The last stage is "failed": the pill is the one that says so, in the destructive variant, and nothing else is drawn.
    assert.equal(
      await page.locator('#view [data-slot="badge"][data-variant="destructive"]').count(),
      1,
      'the pill is red',
    );
    assert.equal(await page.locator('#view p').count(), 0, 'no line under the panda');

    const last = await shows(page);
    const huge = JSON.stringify({
      root: 'a',
      elements: { a: { type: 'Text', props: { text: 'x'.repeat(MAX_VIEW_BYTES) } } },
    });
    for (const [what, data] of [
      ['malformed JSON', '{"part":'],
      [
        'a cycle',
        JSON.stringify({
          root: 'a',
          elements: {
            a: { type: 'Stack', props: { direction: null, gap: null, align: null }, children: ['a'] },
          },
        }),
      ],
      ['unknown part', JSON.stringify({ root: 'a', elements: { a: { type: 'Dance', props: {}, children: [] } } })],
      [
        'unknown pose',
        JSON.stringify({
          root: 'a',
          elements: { a: { type: 'Mascot', props: { pose: 'dance', size: 'large' }, children: [] } },
        }),
      ],
      ['over 64 KB', huge],
    ] as const) {
      const before = (await refusals(page)).length;
      await view(page, data);
      assert.deepEqual(await shows(page), last, `${what}: the last screen stays`);
      assert.equal((await refusals(page)).length, before + 1, `${what}: a debug line goes to the Mac`);
    }
    // After a refusal the next good view still draws.
    await view(page, JSON.stringify(screenFor(null, T0, T0)));
    assert.equal((await shows(page)).pill, 'Ready', 'a good view after a refusal');

    // The Mac stops answering: the phone's own offline screen; the stream's return brings the last good one back.
    await page.evaluate("sent.control.dispatchEvent(new Event('error'))");
    assert.equal((await shows(page)).pill, 'Offline', 'offline screen');
    assert.equal((await shows(page)).pose, 'sleep', 'offline pose');
    await checkNoRepeats(page, 'remote offline');
    await page.evaluate("sent.control.dispatchEvent(new Event('open'))");
    assert.equal((await shows(page)).pill, 'Ready', 'the last screen is back');

    // A test page covers the screen and uncovers the pill; the idle go brings the screen back.
    const go = (url: string) =>
      page.evaluate(
        `sent.control.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ go: ${JSON.stringify(url)} }) }))`,
      );
    await go('/sws/index.html?r=t');
    assert(await page.locator('#view').isHidden(), 'a test hides the screen');
    await page.frameLocator('#f').locator('main').waitFor();
    await checkNoRepeats(page, 'remote during a test (frame)');
    assert(await page.locator('#bar').isVisible(), 'a test shows the pill');
    await go('idle.html');
    assert(await page.locator('#view').isVisible(), 'idle shows the screen');
    assert(await page.locator('#bar').isHidden(), 'the screen has its own pill');
    console.log('Remote view checks passed: 4 screens, 5 refusals kept the last, offline and back, idle and test');
  } finally {
    await page.close();
  }
}
