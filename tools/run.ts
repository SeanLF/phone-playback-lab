// Runs test pages on the phone, in plan order, and writes the comparison page's data.
//   node tools/run.ts --name round4 --label "Simulated bad link" [--sim] [--to phone]
//     [--concurrency N [--stagger MS]] PAGE?QUERY ...
// PAGE?QUERY is a test page; without src= it plays media/long-h264-eac3.mkv (`mise run media`), e.g.
//   "sws/index.html?seg=2&exact=1"  "psvm/index.html?src=media/clip-hevc-ac3.mkv&arm=current"
// --sim sets a bad link (300–450 ms per request, 15 Mbit/s) for the round, then clears it.
// --concurrency N (1 to 3, default 1) runs up to N tests at once, each in its own slot of the phone's
// remote (tools/schedule.ts), starts at least --stagger ms apart. Not with --sim: the simulated link
// caps each response, so tests at once would slow each other down there and not on a real link.
// LAB_PORT points it at another server instance (serve.ts reads the same variable).
// Progress goes out as events (plan, test-start, a timeout's test-failed), so /run/ and the phone's
// pill can follow; results come from the events the pages send back (runs/events.jsonl).
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync, readSync, statSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { pageLabel } from '../ui/arms.ts';
import { type LabEvent, readStored, type Stored } from '../ui/events.ts';
import { rowsFromEvents, summarize } from './results.ts';
import { decide, ended, slots, started } from './schedule.ts';

const SERVER = `http://127.0.0.1:${process.env['LAB_PORT'] || 47099}`;
const EVENTS = 'runs/events.jsonl';
const PAGE_TIMEOUT_MS = 150_000;
const SIM = 'delayMs=300&jitterMs=150&bwKbps=15000';
// The default gap between starts when tests run at once. A test's first picture and first jump, its
// heaviest fetching, take 4 to 6 s on Wi-Fi (rounds wifi5, cell6: first picture at 0.6 to 1.7 s, first
// jump done at 3.7 to 6.2 s, a jump every ~3.3 s after); 8 s keeps one test's start clear of the
// next one's on Wi-Fi and of most cellular first pictures (median ~15 s there, so cellular starts can
// still meet). After the first starts, slots free at uneven times, so starts stay spread out.
const STAGGER_MS = 8000;

const { values: opt, positionals: pages } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    label: { type: 'string' },
    sim: { type: 'boolean', default: false },
    to: { type: 'string', default: 'phone' },
    concurrency: { type: 'string', default: '1' },
    stagger: { type: 'string', default: String(STAGGER_MS) },
  },
});
const round = opt.name ?? '';
if (!/^[\w.-]{1,64}$/.test(round) || pages.length === 0)
  throw new Error(
    'usage: node tools/run.ts --name NAME [--label TEXT] [--sim] [--concurrency N [--stagger MS]] PAGE?QUERY ...  (NAME: letters, digits, . _ -)',
  );
const concurrency = Number(opt.concurrency);
const staggerMs = Number(opt.stagger);
let free = slots(concurrency);
if (!(staggerMs >= 0)) throw new Error('--stagger must be a number of ms ≥ 0');
if (opt.sim && concurrency > 1)
  throw new Error(
    '--sim rounds run one test at a time: the simulated link caps each response, so tests at once would distort it',
  );

const size = () => (existsSync(EVENTS) ? statSync(EVENTS).size : 0);
// Events appended since a byte offset of the events file.
function eventsFrom(offset: number): Stored[] {
  const length = size() - offset;
  if (length <= 0) return [];
  const fd = openSync(EVENTS, 'r');
  try {
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, offset);
    return readStored(buf.toString('utf8'));
  } finally {
    closeSync(fd);
  }
}

async function post(path: string, init: RequestInit = {}): Promise<string> {
  const res = await fetch(`${SERVER}${path}`, { method: 'POST', ...init });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path}: ${res.status} ${text.trim()}`);
  return text;
}
const emit = (event: LabEvent) =>
  post('/events', { headers: { 'content-type': 'application/json' }, body: JSON.stringify(event) });

// Loads a page on the phone; with tests at once, into one slot of a layout of `concurrency` slots
// (one slot keeps the original message, which the remote shows full screen).
const go = (url: string, slot: number) =>
  post(
    `/ctl/go?to=${opt.to}&url=${encodeURIComponent(url)}${concurrency > 1 ? `&slot=${slot}&of=${concurrency}` : ''}`,
  );

async function runTest(test: string, page: string, slot: number, stop: AbortSignal): Promise<string> {
  const offset = size();
  await emit({ type: 'test-start', test });
  const url = `${page}${page.includes('?') ? '&' : '?'}r=${test}`;
  const sent = await go(url, slot);
  if (!sent.startsWith('sent to') || sent.startsWith('sent to 0'))
    throw new Error(`phone not connected (${sent.trim()})`);
  const deadline = Date.now() + PAGE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (stop.aborted) return 'stopped';
    const end = eventsFrom(offset).find((e) => 'test' in e && e.test === test && /^test-(done|failed)$/.test(e.type));
    if (end) return end.type === 'test-failed' ? `failed: ${end.reason}` : 'done';
    await sleep(1000);
  }
  const reason = `no result within ${PAGE_TIMEOUT_MS / 1000} s`;
  await emit({ type: 'test-failed', test, reason });
  return reason;
}

const startOffset = size();
const tests = pages.map((page, i) => ({
  test: `t${i + 1}-${randomBytes(3).toString('hex')}`,
  page,
  label: pageLabel(page),
}));
await emit({ type: 'plan', round, label: opt.label ?? round, tests });
if (opt.sim) await post(`/ctl/link?${SIM}`);
// With tests at once, a line per start and end, timed from the round's start.
const t0 = Date.now();
const log = (line: string) => {
  if (concurrency > 1) console.log(`+${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${line}`);
};
// Starts each test when tools/schedule.ts says, and returns once every test has ended. A test that
// throws (the phone is gone) stops the round, as it always did.
async function runAll(): Promise<void> {
  const stop = new AbortController();
  const errors: unknown[] = [];
  let wake = () => {};
  for (;;) {
    if (errors.length) {
      stop.abort();
      throw errors[0];
    }
    const now = Date.now();
    const d = decide(free, tests.length, { concurrency, staggerMs }, now);
    if (d.kind === 'done') return;
    if (d.kind === 'start') {
      free = started(free, d.slot, now);
      const { test, page } = tests[d.test] ?? { test: '', page: '' };
      log(`slot ${d.slot + 1}  start ${test}  ${page}`);
      runTest(test, page, d.slot, stop.signal)
        .then(async (result) => {
          if (concurrency > 1) {
            log(`slot ${d.slot + 1}  end   ${test}  ${result}`);
            // Unload it so its video stops fetching while the slot waits out the stagger.
            await go('idle.html', d.slot).catch(() => {});
          } else console.log(`${page}  ${result}`);
          free = ended(free, d.slot);
        })
        .catch((error: unknown) => {
          errors.push(error);
        })
        .finally(() => wake());
      continue;
    }
    await new Promise<void>((resolve) => {
      const timer = d.kind === 'wait' ? setTimeout(resolve, d.until - now) : undefined;
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}

try {
  await runAll();
} finally {
  if (opt.sim) await post('/ctl/link');
  // Unload the last test so its video stops; the remote keeps its connection. Sent without a slot,
  // it also takes the remote back to one frame, unloading the others.
  await post(`/ctl/go?to=${opt.to}&url=idle.html`).catch(() => {});
}
const events = eventsFrom(startOffset);
writeFileSync(`runs/${round}.jsonl`, events.map((e) => JSON.stringify(e)).join('\n'));
const data = { label: opt.label ?? round, source: `runs/${round}.jsonl`, rows: rowsFromEvents(events) };
for (const file of [`www/data/${round}.json`, 'www/data/latest.json'])
  writeFileSync(file, JSON.stringify(data, null, 1));
console.table(summarize(data.rows));
console.log(`compare: /compare/?data=${round}`);
