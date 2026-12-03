// The lab's two Hono apps, put together from their parts (serve.ts listens on them; tests run their own):
//   app      /events (server/events.ts), /ctl/… (server/control.ts), the files in www/ (server/files.ts)
//   control  the control routes alone, with or without the /ctl prefix (Tailscale Serve maps /ctl to its port)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono, type MiddlewareHandler } from 'hono';
import { bankRound } from './bank.ts';
import { writeBankPages } from './bank-pages.ts';
import { readStamp, type Stamp, sourcesHash, uncommittedSources } from './build-stamp.ts';
import { controlRoutes } from './control.ts';
import { eventRoutes } from './events.ts';
import { fileRoutes, type Link } from './files.ts';
import { allowedHosts } from './hosts.ts';
import { measurePhone, type PhoneProbe, realProbe } from './phone-link.ts';
import { HEARTBEAT, phones } from './phones.ts';
import { rowsFromEvents, summarize } from './results.ts';
import { runner, SIM } from './runner.ts';
import type { RunnerDeps } from './runner-types.ts';
import { screens } from './screens.ts';

export interface LabOptions {
  // The repository (for HEAD, media/manifest.json and the results bank, results/), the served pages and
  // where rounds' logs are written.
  repo: string;
  www: string;
  runs: string;
  link: Link;
  // The commit checked out, the page sources' hash now, www/'s build stamp and whether the page sources
  // have uncommitted changes (default: from the repo and www/build.json, server/build-stamp.ts).
  head?: () => string;
  sources?: () => string;
  built?: () => Stamp | null;
  uncommitted?: () => boolean;
  pageTimeoutMs?: number;
  appWaitMs?: number;
  wakeTimeoutMs?: number;
  // How often the phones are pinged, and how long one may go without answering (server/phones.ts).
  pingMs?: number;
  silentMs?: number;
  // Where the phone's network is read from (default: tailscale and this Mac's interfaces, server/phone-link.ts).
  probe?: PhoneProbe;
  // Which Host headers are served (default: this Mac's own names).
  hosts?: MiddlewareHandler;
}

// A round's results: its events (runs/<name>.jsonl), the comparison page's data (www/data/), then, unless
// it was aborted, its entry in the results bank (results/, server/bank.ts) and the /results/ page's data.
function saver(o: LabOptions): RunnerDeps['save'] {
  const bank = { results: join(o.repo, 'results'), www: o.www, manifest: join(o.repo, 'media', 'manifest.json') };
  return async ({ spec, events, aborted, commit, device }) => {
    mkdirSync(o.runs, { recursive: true });
    mkdirSync(join(o.www, 'data'), { recursive: true });
    writeFileSync(join(o.runs, `${spec.name}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n'));
    const data = { label: spec.label, device, source: `runs/${spec.name}.jsonl`, rows: rowsFromEvents(events) };
    for (const file of [`${spec.name}.json`, 'latest.json'])
      writeFileSync(join(o.www, 'data', file), JSON.stringify(data, null, 1));
    const summary = summarize(data.rows);
    if (aborted) return { summary, bank: 'Not banked: the round was aborted.' };
    const sim = spec.link === 'sim' ? SIM : null;
    const r = await bankRound(bank, { ...spec, events, sim, commit, device });
    if (!r.ok) return { summary, bank: `Not banked: ${r.why}` };
    writeBankPages(bank.results, o.www);
    return { summary, bank: `results/${r.id}` };
  };
}

export function lab(o: LabOptions): { app: Hono; control: Hono } {
  const events = eventRoutes(join(o.runs, 'events.jsonl'));
  const built = o.built ?? (() => readStamp(o.www));
  const ph = phones(
    events.record,
    { pingMs: o.pingMs ?? HEARTBEAT.pingMs, silentMs: o.silentMs ?? HEARTBEAT.silentMs },
    () => built()?.app ?? null,
    () => !run.running(),
    () => feed.current(),
  );
  const feed = screens((json) => void ph.showView(json));
  events.subscribe(ph.observe);
  events.subscribe(feed.observe);
  const run = runner({
    phones: ph,
    link: o.link,
    events,
    head: o.head ?? (() => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: o.repo, encoding: 'utf8' }).trim()),
    sources: o.sources ?? (() => sourcesHash(o.repo)),
    built,
    uncommitted: o.uncommitted ?? (() => uncommittedSources(o.repo)),
    phonePath: () => measurePhone(o.probe ?? realProbe()),
    save: saver(o),
    pageTimeoutMs: o.pageTimeoutMs ?? 150_000,
    appWaitMs: o.appWaitMs ?? 5000,
    wakeTimeoutMs: o.wakeTimeoutMs ?? 15 * 60_000,
  });
  events.tagWith(run.eventDevice);
  const ctl = controlRoutes({
    phones: ph,
    link: o.link,
    runner: run,
    taken: (name) => existsSync(join(o.runs, `${name}.jsonl`)),
  });
  const hosts = o.hosts ?? allowedHosts();

  const app = new Hono();
  app.use('*', hosts);
  app.route('/', events.app);
  app.route('/ctl', ctl);
  app.route('/', fileRoutes(o.www, o.link, events.record));

  const control = new Hono();
  control.use('*', hosts);
  control.route('/ctl', ctl);
  control.route('/', ctl);
  return { app, control };
}
