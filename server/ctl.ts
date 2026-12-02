// Remote control for test pages: the phone's remote page holds an event stream (GET events); the
// Mac's shell posts a page path (POST go) and the phone loads it, or changes the bad link (POST link).
// POST go?url=…&slot=1&of=3 loads it into slot 1 of 3 stacked frames (ui/slots.ts); without slot
// and of, the message keeps its original shape and the phone shows one frame.
import { Hono } from 'hono';
import { type SSEStreamingApi, streamSSE } from 'hono/streaming';
import { type Go, MAX_SLOTS, placement } from '../ui/slots.ts';
import type { Link } from './files.ts';

interface Client {
  id: string;
  ua: string;
  page: string;
  since: string;
  stream: SSEStreamingApi;
}
const RELATIVE_PATH = /^\w[\w./-]*(\?[^\s#]*)?$/;
const LINK_KEYS = ['delayMs', 'jitterMs', 'slowPct', 'bwKbps'] as const;
const LINK_MAX = { delayMs: 60_000, jitterMs: 60_000, slowPct: 100, bwKbps: 10_000_000 } as const;

export function ctlRoutes(link: Link): Hono {
  const clients = new Set<Client>();
  const routes = new Hono();

  // Only the Mac's own shell drives the phone: no browser (cross-site or same-site) posts at all.
  routes.use('*', async (c, next) => {
    if (c.req.method === 'POST' && (c.req.header('origin') || c.req.header('sec-fetch-site')))
      return c.text('browser requests refused\n', 403);
    await next();
  });

  routes.get('/events', (c) => {
    const ua = /iPhone|Macintosh/.exec(c.req.header('user-agent') ?? '')?.[0] ?? '?';
    return streamSSE(c, async (stream) => {
      const client: Client = {
        id: c.req.query('id') ?? (ua === 'iPhone' ? 'phone' : 'mac'),
        ua,
        page: c.req.query('page') ?? '',
        since: new Date().toISOString().slice(11, 19),
        stream,
      };
      clients.add(client);
      stream.onAbort(() => {
        clients.delete(client);
      });
      while (!stream.aborted) {
        await stream.writeln(': ping\n');
        await stream.sleep(15_000);
      }
    });
  });

  routes.get('/clients', (c) => c.json([...clients].map(({ id, ua, page, since }) => ({ id, ua, page, since }))));

  routes.post('/go', async (c) => {
    const url = c.req.query('url') ?? '',
      to = c.req.query('to') ?? 'phone';
    if (url !== 'reload-remote' && !RELATIVE_PATH.test(url)) return c.text('url must be a relative path\n', 400);
    const msg: Go = { go: url };
    for (const k of ['slot', 'of'] as const) {
      const q = c.req.query(k);
      if (q !== undefined) msg[k] = Number(q);
    }
    if (!placement(msg)) return c.text(`slot must be an integer below of, and of at most ${MAX_SLOTS}\n`, 400);
    const targets = [...clients].filter((k) => to === 'all' || k.id === to);
    await Promise.all(targets.map((k) => k.stream.writeSSE({ data: JSON.stringify(msg) })));
    return c.text(`sent to ${targets.length}\n`);
  });

  // POST link?delayMs=300&jitterMs=150&bwKbps=15000 sets the bad link for video files; keys left out
  // go back to 0. GET link shows it.
  routes.get('/link', (c) => c.json(link));
  routes.post('/link', (c) => {
    const next = { ...link };
    for (const k of LINK_KEYS) {
      const n = Number(c.req.query(k) ?? 0);
      if (!Number.isFinite(n) || n < 0 || n > LINK_MAX[k])
        return c.text(`${k} must be a number from 0 to ${LINK_MAX[k]}\n`, 400);
      next[k] = n;
    }
    Object.assign(link, next);
    return c.json(link);
  });
  return routes;
}
