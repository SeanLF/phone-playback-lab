// The lab's two Hono apps, put together from their parts (serve.ts listens on them; tests run their own):
//   app      /events (server/events.ts), /ctl/… (server/control.ts), the files in www/ (server/files.ts)
//   control  the control routes alone, with or without the /ctl prefix (Tailscale Serve maps /ctl to its port)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono, type MiddlewareHandler } from 'hono';
import type { Stored } from '../ui/events.ts';
import { controlRoutes } from './control.ts';
import { eventRoutes } from './events.ts';
import { fileRoutes, type Link } from './files.ts';
import { allowedHosts } from './hosts.ts';
import { phones } from './phones.ts';
import { rowsFromEvents, summarize } from './results.ts';
import { runner } from './runner.ts';
import type { RunnerDeps } from './runner-types.ts';

export interface LabOptions {
  // The repository (for HEAD), the served pages and where rounds are written.
  repo: string;
  www: string;
  runs: string;
  link: Link;
  head?: () => string;
  built?: () => string | null;
  pageTimeoutMs?: number;
  wakeTimeoutMs?: number;
  // Which Host headers are served (default: this Mac's own names).
  hosts?: MiddlewareHandler;
}

// The build stamp rolldown.config.ts writes next to the pages it built.
const buildStamp = (www: string): string | null => {
  try {
    const { build } = JSON.parse(readFileSync(join(www, 'build.json'), 'utf8')) as { build?: unknown };
    return typeof build === 'string' ? build : null;
  } catch {
    return null;
  }
};

// A round's results: its events (runs/<name>.jsonl) and the comparison page's data (www/data/).
function saver(runs: string, www: string): RunnerDeps['save'] {
  return (name: string, label: string, events: Stored[]) => {
    mkdirSync(runs, { recursive: true });
    mkdirSync(join(www, 'data'), { recursive: true });
    writeFileSync(join(runs, `${name}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n'));
    const data = { label, source: `runs/${name}.jsonl`, rows: rowsFromEvents(events) };
    for (const file of [`${name}.json`, 'latest.json'])
      writeFileSync(join(www, 'data', file), JSON.stringify(data, null, 1));
    return summarize(data.rows);
  };
}

export function lab(o: LabOptions): { app: Hono; control: Hono } {
  const events = eventRoutes(join(o.runs, 'events.jsonl'));
  const ph = phones(events.record);
  events.subscribe(ph.observe);
  const run = runner({
    phones: ph,
    link: o.link,
    events,
    head: o.head ?? (() => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: o.repo, encoding: 'utf8' }).trim()),
    built: o.built ?? (() => buildStamp(o.www)),
    save: saver(o.runs, o.www),
    pageTimeoutMs: o.pageTimeoutMs ?? 150_000,
    wakeTimeoutMs: o.wakeTimeoutMs ?? 15 * 60_000,
  });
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
