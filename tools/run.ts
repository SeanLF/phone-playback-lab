// Starts a round of test pages (round.start, server/runner.ts) and follows it to the end.
//   node tools/run.ts --name round4 --label "Simulated bad link" (--sim | --link wifi|cellular) [--to phone]
//     [--desktop [N] | --concurrency N [--stagger MS]] PAGE?QUERY ...
// PAGE?QUERY is a test page; without src= it plays media/long-h264-eac3.mkv (`mise run media`), e.g.
//   "sws/index.html?seg=2&exact=1"  "psvm/index.html?src=media/clip-hevc-ac3.mkv&arm=current"
// --sim sets a bad link (300–450 ms per request, 15 Mbit/s) for the round, then clears it; otherwise
// --link says which real link the phone is on, for the results bank (results/, server/bank.ts).
// --concurrency N (1 to 3, default 1) runs up to N tests at once, each in its own slot of the phone's
// remote, starts at least --stagger ms apart (default 8000). Not with --sim.
// The server refuses the round unless the phone is awake, the pages are built from the tree's page
// sources and they are committed, the phone's remote is the built one, the link is clear, no round
// is running and the phone's real network fits --sim / --link (Tailscale's view of the phone; set
// LAB_PHONE_HOST to its Tailscale name when several iOS devices are on the tailnet), and says which check failed. The round runs in the server: Ctrl-C aborts it (link
// cleared, phone idled); so does `node tools/ctl.ts round.abort` from anywhere.
// --desktop (default 5 remotes) requires --sim and LAB_PORT for an isolated lab server.

import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { isDefinedError, safe } from '@orpc/client';
import { MAX_DESKTOP_REMOTES } from '../ui/events.ts';
import { control } from './ctl.ts';
import { desktopRemotes } from './desktop-remotes.ts';

const args = process.argv.slice(2);
const desktopArg = args.indexOf('--desktop');
const separator = args.indexOf('--');
if (
  desktopArg !== -1 &&
  (separator === -1 || desktopArg < separator) &&
  !/^[+-]?\d+(?:\.\d+)?$/.test(args[desktopArg + 1] ?? '')
)
  args.splice(desktopArg, 1, '--desktop=5');
const { values: opt, positionals: pages } = parseArgs({
  args,
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    label: { type: 'string' },
    sim: { type: 'boolean', default: false },
    link: { type: 'string' },
    to: { type: 'string', default: 'phone' },
    concurrency: { type: 'string' },
    stagger: { type: 'string' },
    desktop: { type: 'string' },
  },
});
if (!opt.name || pages.length === 0)
  throw new Error(
    'usage: node tools/run.ts --name NAME [--label TEXT] (--sim | --link wifi|cellular) [--desktop [N] | --concurrency N [--stagger MS]] PAGE?QUERY ...',
  );

const port = Number(process.env['LAB_PORT'] || 47099);
const count = opt.desktop === undefined ? null : Number(opt.desktop);
if (count !== null) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_DESKTOP_REMOTES)
    throw new Error(`--desktop needs a count from 1 to ${MAX_DESKTOP_REMOTES}.`);
  if (!opt.sim || opt.link || opt.concurrency || opt.stagger)
    throw new Error('--desktop uses --sim and one test per remote.');
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 47099 || port === 47100)
    throw new Error('--desktop needs LAB_PORT set to an isolated lab server.');
}

const lab = control(port);
let stopping = false;
const stop = () => {
  stopping = true;
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

async function follow(id: string): Promise<number> {
  const t0 = Date.now();
  const log = (line: string) => console.log(`+${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${line}`);
  let shown = new Map<string, string>();
  let paused = false;
  function progress(s: Awaited<ReturnType<typeof lab.round.status>>) {
    const now = new Map((s.round?.running ?? []).map((t) => [t.test, `slot ${t.slot + 1}  ${t.test}  ${t.page}`]));
    for (const [test, line] of shown) if (!now.has(test)) log(`end    ${line}  ${s.round?.outcomes[test] ?? ''}`);
    for (const [test, line] of now) if (!shown.has(test)) log(`start  ${line}`);
    shown = now;
  }
  while (!stopping) {
    const s = await lab.round.status({ to: opt.to });
    if (s.last?.id === id) {
      const { outcome, why, summary, bank } = s.last;
      log(`${outcome}${why ? `: ${why}` : ''}`);
      console.table(summary);
      console.log(bank ?? '', `\ncompare: /compare/?data=${opt.name}`);
      return outcome === 'done' ? 0 : 1;
    }
    progress(s);
    if ((s.round?.paused === true) !== paused) {
      paused = !paused;
      const why = s.refusals
        .filter((r) => r.check !== 'round')
        .map((r) => r.why)
        .join(' ');
      log(paused ? `waiting for the phone: ${why}` : 'the phone is back');
    }
    await sleep(1000);
  }
  return 130;
}

async function start(desktop: string[] | undefined) {
  const [error, started] = await safe(
    lab.round.start({
      name: opt.name as string,
      pages,
      sim: opt.sim,
      to: opt.to,
      ...(desktop && { desktop }),
      ...(opt.concurrency === undefined ? {} : { concurrency: Number(opt.concurrency) }),
      ...(opt.link === undefined ? {} : { link: opt.link as 'wifi' | 'cellular' }),
      ...(opt.label === undefined ? {} : { label: opt.label }),
      ...(opt.stagger === undefined ? {} : { staggerMs: Number(opt.stagger) }),
    }),
  );
  if (!error) return started;
  if (isDefinedError(error)) {
    for (const r of error.data.refusals) console.error(`refused (${r.check}): ${r.why}`);
  } else {
    console.error(error.message, (error as { data?: unknown }).data ?? '');
  }
  return null;
}

async function main(): Promise<number> {
  const desktop = count === null ? null : await desktopRemotes(port, count, lab);
  let unfinished: string | undefined;
  try {
    if (stopping) return 130;
    const started = await start(desktop?.ids);
    if (!started) return 1;
    unfinished = started.id;
    const code = await follow(started.id);
    if (code !== 130) unfinished = undefined;
    return code;
  } finally {
    try {
      if (unfinished) {
        const r = await lab.round.abort({ to: opt.to, id: unfinished });
        if (r.aborted) console.log(`aborted ${r.aborted}`);
      }
    } finally {
      await desktop?.close();
    }
  }
}
process.exitCode = await main();
