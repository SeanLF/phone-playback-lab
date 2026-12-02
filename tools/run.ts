// Starts a round of test pages on the phone (round.start, server/runner.ts) and follows it to the end.
//   node tools/run.ts --name round4 --label "Simulated bad link" (--sim | --link wifi|cellular) [--to phone]
//     [--concurrency N [--stagger MS]] PAGE?QUERY ...
// PAGE?QUERY is a test page; without src= it plays media/long-h264-eac3.mkv (`mise run media`), e.g.
//   "sws/index.html?seg=2&exact=1"  "psvm/index.html?src=media/clip-hevc-ac3.mkv&arm=current"
// --sim sets a bad link (300–450 ms per request, 15 Mbit/s) for the round, then clears it; otherwise
// --link says which real link the phone is on, for the results bank (results/, server/bank.ts).
// --concurrency N (1 to 3, default 1) runs up to N tests at once, each in its own slot of the phone's
// remote, starts at least --stagger ms apart (default 8000). Not with --sim.
// The server refuses the round unless the phone is awake, the pages are built from the tree's page
// sources and they are committed, the phone's remote is the built one, the link is clear and no round
// is running, and says which check failed. The round runs in the server: Ctrl-C aborts it (link
// cleared, phone idled); so does `node tools/ctl.ts round.abort` from anywhere.
// LAB_PORT points it at another server instance.

import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { isDefinedError, safe } from '@orpc/client';
import { control } from './ctl.ts';

const { values: opt, positionals: pages } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    label: { type: 'string' },
    sim: { type: 'boolean', default: false },
    link: { type: 'string' },
    to: { type: 'string', default: 'phone' },
    concurrency: { type: 'string', default: '1' },
    stagger: { type: 'string' },
  },
});
if (!opt.name || pages.length === 0)
  throw new Error(
    'usage: node tools/run.ts --name NAME [--label TEXT] (--sim | --link wifi|cellular) [--concurrency N [--stagger MS]] PAGE?QUERY ...',
  );

const lab = control();
const [error, started] = await safe(
  lab.round.start({
    name: opt.name,
    pages,
    sim: opt.sim,
    to: opt.to,
    concurrency: Number(opt.concurrency),
    ...(opt.link === undefined ? {} : { link: opt.link as 'wifi' | 'cellular' }),
    ...(opt.label === undefined ? {} : { label: opt.label }),
    ...(opt.stagger === undefined ? {} : { staggerMs: Number(opt.stagger) }),
  }),
);
if (error) {
  if (isDefinedError(error)) for (const r of error.data.refusals) console.error(`refused (${r.check}): ${r.why}`);
  else console.error(error.message, (error as { data?: unknown }).data ?? '');
  process.exit(1);
}

let stopping = false;
process.on('SIGINT', () => {
  if (stopping) process.exit(130);
  stopping = true;
  console.log('aborting the round…');
  void lab.round.abort({ to: opt.to }).then((r) => console.log(`aborted ${r.aborted ?? 'nothing'}`));
});

// A line per test start and end, timed from the round's start.
const t0 = Date.now();
const log = (line: string) => console.log(`+${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${line}`);
let shown = new Map<string, string>();
let paused = false;
for (;;) {
  const s = await lab.round.status({ to: opt.to });
  if (s.last?.id === started.id) {
    const { outcome, why, summary, bank } = s.last;
    console.log(`${outcome}${why ? `: ${why}` : ''}`);
    console.table(summary);
    if (bank) console.log(bank);
    console.log(`compare: /compare/?data=${opt.name}`);
    process.exit(outcome === 'done' ? 0 : 1);
  }
  const now = new Map((s.round?.running ?? []).map((t) => [t.test, `slot ${t.slot + 1}  ${t.test}  ${t.page}`]));
  for (const [test, line] of shown) if (!now.has(test)) log(`end    ${line}  ${s.round?.outcomes[test] ?? ''}`);
  for (const [test, line] of now) if (!shown.has(test)) log(`start  ${line}`);
  shown = now;
  if ((s.round?.paused ?? false) !== paused) {
    paused = !paused;
    log(
      paused
        ? `waiting for the phone: ${s.refusals.flatMap((r) => (r.check === 'round' ? [] : [r.why])).join(' ')}`
        : 'the phone is back',
    );
  }
  await sleep(1000);
}
