// Runs one test without an iframe (frame=0, #34) in headless WebKit against a lab server of its own, and
// checks that the video's requests went through the Service Worker: the remote at /sws/remote.html is the
// worker's client, it holds no test page in a frame, the worker served the test's playlist and segments
// (its log, tagged with the test id), and the Mac served the film's byte ranges for that test.
//   mise run frameless          (needs `mise run build` and the default film from `mise run media`)
// Screenshots of the finished test go to runs/frameless/. The server listens on LAB_PORT and LAB_CTL_PORT (default 47999 and 48000), never the live lab's ports.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { webkit } from 'playwright';
import type { Stored } from '../ui/events.ts';
import { control } from './ctl.ts';

const PORT = Number(process.env['LAB_PORT'] || 47999);
const CTL_PORT = Number(process.env['LAB_CTL_PORT'] || 48000);
if (PORT === 47099 || CTL_PORT === 47100) throw new Error('47099 and 47100 are the live lab: pick other ports.');
const origin = `http://127.0.0.1:${PORT}`;
const TEST = 'frameless-check';
// The default film, two jumps: enough to fetch the index, the playlist and segments at three places.
const PAGE = `sws/index.html?frame=0&seeks=600,1200&r=${TEST}`;
// Then the same page framed, as an A/B round alternates them: the frameless test must be unmounted first.
const FRAMED = 'framed-check';
const NEXT = `sws/index.html?seeks=600&r=${FRAMED}`;
// A frameless test cut short just after its first picture (as a timeout or a failure would), then another:
// the first one's jumps, marked in the same document, must not reach the second's report.
const CUT = 'cut-check';
const AFTER = 'after-cut-check';

const server = spawn(process.execPath, ['serve.ts'], {
  env: { ...process.env, LAB_PORT: String(PORT), LAB_CTL_PORT: String(CTL_PORT) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const stopped = once(server, 'exit');
const failures: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`);
  if (!ok) failures.push(what);
};

// Every event the server records from now on, debug lines and request timings included.
async function collect(events: Stored[], signal: AbortSignal): Promise<void> {
  const res = await fetch(`${origin}/events?debug=1`, { signal });
  if (!res.body) throw new Error('no event stream');
  let buffer = '';
  try {
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) if (line.startsWith('data:')) events.push(JSON.parse(line.slice(5)) as Stored);
    }
  } catch {
    /* aborted */
  }
}

async function until<T>(what: string, get: () => T | Promise<T>, ms: number): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

try {
  await until(
    'the server',
    () =>
      fetch(`${origin}/build.json`).then(
        (r) => r.ok,
        () => false,
      ),
    10_000,
  );
  const events: Stored[] = [];
  const stop = new AbortController();
  void collect(events, stop.signal);
  const browser = await webkit.launch();
  console.log(`WebKit ${browser.version()}, server on ${origin}`);
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    // Headless WebKit grants no wake lock: stand one in, as tools/check-appearance.ts does, so the remote shows
    // the test rather than its Start screen.
    await page.addInitScript({
      content: `if (window === window.top) Object.defineProperty(navigator, 'wakeLock', {
        value: { request: async () => Object.assign(new EventTarget(), { released: false }) },
      });`,
    });
    await page.goto(`${origin}/sws/remote.html?id=check`);
    const lab = control(PORT);
    await until('the remote to connect', async () => (await lab.phone.status()).find((p) => p.id === 'check'), 10_000);
    await lab.phone.go({ url: PAGE, to: 'check' });
    const ended = (test: string) =>
      until(
        `${test} to end`,
        () => events.find((e) => (e.type === 'test-done' || e.type === 'test-failed') && e.test === test),
        120_000,
      );
    const end = await ended(TEST);
    check(end.type === 'test-done', `the test ended: ${JSON.stringify(end)}`);

    // Evaluated in the page (Node's types have no DOM).
    const look = async () =>
      (await page.evaluate(`({
      controller: navigator.serviceWorker.controller?.scriptURL ?? null,
      frames: [...document.querySelectorAll('iframe')].map((f) => f.src),
      videos: document.querySelectorAll('#solo video').length,
    })`)) as { controller: string | null; frames: string[]; videos: number };
    const shell = await look();
    // The finished test as the phone shows it, light and dark.
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: `runs/frameless/frameless-390-${colorScheme}.png` });
    }
    check(
      shell.controller === `${origin}/sws/sw.js`,
      `the remote is the Service Worker's client (${shell.controller})`,
    );
    check(
      shell.frames.every((src) => src === 'about:blank'),
      `no test page in a frame (${shell.frames.join(', ')})`,
    );
    check(shell.videos === 1, "the video is in the remote's own document");

    const startup = events.find((e) => e.type === 'startup' && e.test === TEST);
    check(
      startup?.type === 'startup' && startup.arm === 'sws2-frameless',
      `its arm says so (${startup && 'arm' in startup ? startup.arm : 'no startup'})`,
    );
    const swLines = events.flatMap((e) =>
      e.type === 'debug' && e.src === 'log' && e.line.includes(`test=${TEST}`) ? [e.line] : [],
    );
    for (const name of ['index.m3u8', 'init.mp4', 'seg-'])
      check(
        swLines.some((l) => l.includes(`req ${name}`)),
        `the Service Worker served the video's ${name}${name === 'seg-' ? '*.m4s' : ''}`,
      );
    const ranges = events.filter((e) => e.type === 'request' && e.test === TEST && e.status === 206);
    check(ranges.length > 0, `the Mac served ${ranges.length} byte ranges of the film for this test`);
    console.log(`\nService Worker log for ${TEST} (${swLines.length} lines), first ones:`);
    for (const l of swLines.slice(0, 8)) console.log(`  ${l}`);
    const jumps = events.filter((e) => e.type === 'jump' && e.test === TEST);
    console.log(
      `first picture ${startup?.type === 'startup' ? startup.firstFrameMs : '-'} ms; jumps ${jumps.map((j) => (j.type === 'jump' ? (j.ms ?? 'no picture') : '-')).join(', ')} ms`,
    );

    await lab.phone.go({ url: NEXT, to: 'check' });
    const next = await ended(FRAMED);
    const after = await look();
    check(next.type === 'test-done', `then the framed test ended: ${JSON.stringify(next)}`);
    check(
      after.videos === 0 && after.frames[0]?.includes('/sws/index.html') === true,
      'it ran in the frame, the frameless test unmounted',
    );
    const arm = events.find((e) => e.type === 'startup' && e.test === FRAMED);
    check(arm?.type === 'startup' && arm.arm === 'sws2', 'its arm is the plain one');
    const late = events.filter((e) => 'test' in e && e.test === TEST && e.type !== 'request' && e.type !== 'debug');
    check(
      late.every((e) => e.at <= next.at),
      'the frameless test sent no results after it was unmounted',
    );

    await lab.phone.go({ url: `sws/index.html?frame=0&seeks=600,1200,300&r=${CUT}`, to: 'check' });
    await until(
      "the cut test's first picture",
      () => events.find((e) => e.type === 'startup' && e.test === CUT),
      60_000,
    );
    await lab.phone.go({ url: `sws/index.html?frame=0&seeks=600,1200&r=${AFTER}`, to: 'check' });
    const afterEnd = await ended(AFTER);
    check(afterEnd.type === 'test-done', `the test after it ended: ${JSON.stringify(afterEnd)}`);
    const steps = events.flatMap((e) => (e.type === 'step-start' && e.test === AFTER ? [e.jump ?? 0] : []));
    check(steps.join(',') === '0,1,2', `its timers started once per step, its own (${steps.join(',')})`);
  } finally {
    stop.abort();
    await browser.close();
  }
} finally {
  server.kill();
  await stopped;
}
console.log(failures.length ? `${failures.length} checks failed` : 'Frameless check passed');
process.exitCode = failures.length ? 1 : 0;
