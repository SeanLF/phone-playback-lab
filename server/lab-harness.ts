// For tests: a lab server on a real socket (server/lab.ts) in a temporary directory, the typed client
// the tools use, and the fake remote (tools/fake-remote.ts) as its phone. HEAD and the page sources' hash
// are given, not read from git and the tree; www/build.json is written as a build would (stamp; null: none).
// Call stopAll after each test.
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { safe } from '@orpc/client';
import { control } from '../tools/ctl.ts';
import { fakeRemote } from '../tools/fake-remote.ts';
import { readStored } from '../ui/events.ts';
import { reduce } from '../ui/round.ts';
import { type Stamp, writeStamp } from './build-stamp.ts';
import type { Link } from './files.ts';
import { type LabOptions, lab } from './lab.ts';
import type { PhoneProbe } from './phone-link.ts';

// A probe where the Mac is on 192.0.2.0/24 (RFC 5737) and its one iOS peer is at `curAddr` ('' : relay only).
// `ping` is what `tailscale ping` prints (default: a pong over curAddr, or via DERP when it is '').
export const probeWith = (curAddr: string, o: { online?: boolean; host?: string; ping?: string } = {}): PhoneProbe => ({
  tailscale: async () =>
    JSON.stringify({
      Peer: {
        'nodekey:1': {
          HostName: 'test-phone',
          OS: 'iOS',
          Online: o.online ?? true,
          TailscaleIPs: ['100.64.0.2'],
          CurAddr: curAddr,
          Relay: 'test',
        },
      },
    }),
  ping: async () => o.ping ?? `pong from test-phone (100.64.0.2) via ${curAddr || 'DERP(test)'} in 5ms`,
  interfaces: () => [{ address: '192.0.2.10', netmask: '255.255.255.0' }],
  host: o.host,
});

export const HEAD = 'a'.repeat(40);
// Page sources, remote shells and apps, by hash: the current ones and older ones.
export const SRC = 'c'.repeat(64);
export const OLD_SRC = 'd'.repeat(64);
export const SHELL = 'e'.repeat(64);
export const OLD_SHELL = 'f'.repeat(64);
export const APP = '1'.repeat(64);
export const OLD_APP = '2'.repeat(64);
const stops: (() => void)[] = [];
export const stopAll = () => {
  for (const stop of stops.splice(0)) stop();
};

export async function start(o: Partial<LabOptions> & { stamp?: Stamp | null } = {}) {
  const { stamp = { build: SRC, shell: SHELL, app: APP }, ...opts } = o;
  const dir = mkdtempSync(join(tmpdir(), 'lab-'));
  const www = opts.www ?? join(dir, 'www');
  mkdirSync(www, { recursive: true });
  if (stamp) writeStamp(www, stamp);
  const link: Link = { delayMs: 0, jitterMs: 0, slowPct: 0, bwKbps: 0 };
  const { app } = lab({
    repo: dir,
    runs: join(dir, 'runs'),
    link,
    head: () => HEAD,
    sources: () => SRC,
    uncommitted: () => false,
    probe: probeWith('192.0.2.77:41641'),
    hosts: async (_c, next) => next(),
    ...opts,
    www,
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }) as Server;
  // The server's end of every connection by the client's port, to see which it has closed.
  const sockets = new Map<number, Socket>();
  server.on('connection', (s: Socket) => sockets.set(s.remotePort ?? 0, s));
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  stops.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${port}`;
  const ctl = control(port);
  // The fake remote; its shell, app and its test pages' build are www/build.json's unless given, at path (default
  // /remote.html).
  const phone = (
    screen: 'awake' | 'unguarded' | 'hidden' = 'awake',
    o: { id?: string; shell?: string; app?: string; update?: boolean; pages?: string; path?: string } = {},
  ) =>
    fakeRemote(url, { screen, ...o }).then((f) => {
      stops.push(f.close);
      return f;
    });
  // Use the real route without Node's socket buffers, so the unread body backpressures SSE at once.
  const unreadPhone = async () => {
    const { body } = await app.request('/ctl/events?id=phone');
    if (!body) throw new Error('no control stream');
    const reader = body.getReader();
    stops.push(() => void reader.cancel().catch(() => {}));
    return reader;
  };
  // The round's events as the server wrote them, folded.
  const results = (name: string) => {
    const events = readStored(readFileSync(join(dir, 'runs', `${name}.jsonl`), 'utf8'));
    return { events, round: events.reduce(reduce, null) };
  };
  return { dir, www, url, ctl, link, phone, unreadPhone, results, sockets };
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
