// The remote's status pill (www/remote.html, ui/remote-markup.ts, ui/pill.ts) at a phone's width: its longest texts show whole.
// A round of 12 tests of the longest page name, its last test on its last jump, and the round done with
// every run failed (the app adds " · N failed").
import { readFileSync } from 'node:fs';
import type { Page } from 'playwright';
import type { LabEvent, Stored } from '../ui/events.ts';
import { pill } from '../ui/pill.ts';
import { MARKUP } from '../ui/remote-markup.ts';
import { reduce } from '../ui/round.ts';

const PAGE = 'sws/index.html?exact=1&tail=exact&stream=1&ahead=3&frame=0&bw=15000';
const N = 12;

function texts(): string[] {
  const at = new Date().toISOString();
  const tests = Array.from({ length: N }, (_, i) => ({ test: `t${i + 1}`, page: PAGE, label: '' }));
  const jumps = [10, 20, 30, 40, 50];
  const startup = { type: 'startup', arm: 'sws2', firstFrameMs: 900, clock: 'presented', duration: 90, jumps } as const;
  const failed = (test: string): LabEvent => ({ type: 'test-failed', test, reason: 'x' });
  // One test at a time, each failing, the last one running.
  const events: LabEvent[] = [
    { type: 'plan', round: 'r', label: 'r', tests },
    ...tests.flatMap(({ test }, i): LabEvent[] => [
      { type: 'test-start', test },
      { ...startup, test },
      ...(i < N - 1 ? [failed(test)] : []),
    ]),
  ];
  return [events, [...events, failed(`t${N}`)]].map((list) => {
    const r = list.map((e): Stored => ({ ...e, at })).reduce(reduce, null);
    const p = r && pill(r, Date.now());
    if (p?.state === 'running') return p.text;
    if (p?.state === 'done') return `${p.text} · ${p.failed} failed`;
    throw new Error(`unexpected pill: ${JSON.stringify(p)}`);
  });
}

// www/remote.html without its script, with the app's markup (ui/remote-markup.ts) and styles, to serve.
export const remotePage = () => ({
  contentType: 'text/html',
  body: readFileSync('www/remote.html', 'utf8')
    .replace(/<script[^>]*><\/script>/, '<link rel="stylesheet" href="/remote-app.css">')
    .replace('<div id="app"></div>', `<div id="app">${MARKUP}</div>`),
});

// The remote page without its script; each text in the pill as ui/remote-app.ts shows it. Returns what doesn't fit.
export async function checkPill(page: Page, url: string, shot: string): Promise<string[]> {
  await page.goto(url);
  const cut: string[] = [];
  for (const [i, text] of texts().entries()) {
    const fits = await page.evaluate<boolean>(`(() => {
      document.body.removeAttribute('data-loading');
      const bar = document.querySelector('#bar');
      const msg = document.querySelector('#msg');
      Object.assign(bar.dataset, { state: 'running', progress: '' });
      msg.textContent = ${JSON.stringify(text)};
      return msg.scrollWidth <= msg.clientWidth;
    })()`);
    await page.screenshot({
      path: `${shot}-${i + 1}.png`,
      clip: { x: 0, y: 0, width: page.viewportSize()?.width ?? 390, height: 60 },
    });
    if (!fits) cut.push(`${shot}: the pill cuts "${text}"`);
  }
  return cut;
}
