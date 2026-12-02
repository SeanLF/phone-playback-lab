// For tests: a lab server on a real socket (server/lab.ts) in a temporary directory, the typed client
// the tools use, and the fake remote (tools/fake-remote.ts) as its phone. HEAD and www/'s build are
// given, not read from git. Call stopAll after each test.
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { safe } from '@orpc/client';
import { control } from '../tools/ctl.ts';
import { fakeRemote } from '../tools/fake-remote.ts';
import { readStored } from '../ui/events.ts';
import { reduce } from '../ui/round.ts';
import type { Link } from './files.ts';
import { type LabOptions, lab } from './lab.ts';

export const HEAD = 'a'.repeat(40);
export const OLD = 'b'.repeat(40);
const stops: (() => void)[] = [];
export const stopAll = () => {
  for (const stop of stops.splice(0)) stop();
};

export async function start(o: Partial<LabOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lab-'));
  const link: Link = { delayMs: 0, jitterMs: 0, slowPct: 0, bwKbps: 0 };
  const { app } = lab({
    repo: dir,
    www: join(dir, 'www'),
    runs: join(dir, 'runs'),
    link,
    head: () => HEAD,
    built: () => HEAD,
    hosts: async (_c, next) => next(),
    ...o,
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }) as Server;
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  stops.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${port}`;
  const ctl = control(port);
  const phone = (build = HEAD, screen: 'awake' | 'unguarded' | 'hidden' = 'awake') =>
    fakeRemote(url, { build, screen }).then((f) => {
      stops.push(f.close);
      return f;
    });
  // The round's events as the server wrote them, folded.
  const results = (name: string) => {
    const events = readStored(readFileSync(join(dir, 'runs', `${name}.jsonl`), 'utf8'));
    return { events, round: events.reduce(reduce, null) };
  };
  return { dir, url, ctl, link, phone, results };
}

export type Lab = Awaited<ReturnType<typeof start>>;

export async function until<T>(get: () => Promise<T>, ok: (v: T) => boolean, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

// A round on Wi-Fi unless it is a sim round.
export const round = (l: Lab, pages: string[], extra: { sim?: boolean; concurrency?: number } = {}) =>
  safe(
    l.ctl.round.start({ name: 'r1', pages, staggerMs: 0, ...(extra.sim ? {} : { link: 'wifi' as const }), ...extra }),
  );

export const status = (l: Lab) => l.ctl.round.status({});
