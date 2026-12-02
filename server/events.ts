// The lab's event log: POST /events validates one event (ui/events.ts), stamps it, appends it to a
// JSONL file and re-broadcasts it to every GET /events stream (Server-Sent Events). A new stream
// first gets the current round's events, so a page opened mid-round catches up. Debug and request events
// are stored but only streamed with ?debug=1: the phone's stream stays quiet while it measures. Request
// events come from the server itself (record, for server/files.ts); POST /events refuses them.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { csrf } from 'hono/csrf';
import { type SSEStreamingApi, streamSSE } from 'hono/streaming';
import { type LabEvent, parseEvent, type Stored } from '../ui/events.ts';

interface Listener {
  stream: SSEStreamingApi;
  debug: boolean;
}

// Debug and request events: kept in the file, streamed only to ?debug=1 listeners, not part of the round.
const quiet = (e: LabEvent) => e.type === 'debug' || e.type === 'request';

export function eventRoutes(file: string): { app: Hono; record: (event: LabEvent) => void } {
  mkdirSync(dirname(file), { recursive: true });
  const listeners = new Set<Listener>();
  let round: Stored[] = [];

  const accept = (event: LabEvent): void => {
    const stored: Stored = { ...event, at: new Date().toISOString() };
    appendFileSync(file, `${JSON.stringify(stored)}\n`);
    if (event.type === 'plan') round = [];
    if (!quiet(event)) round.push(stored);
    const data = JSON.stringify(stored);
    for (const l of listeners)
      if (l.debug || !quiet(event)) l.stream.writeSSE({ data }).catch(() => listeners.delete(l));
  };

  const app = new Hono();
  // Hono's CSRF check refuses other sites' form-like posts (beacons are text/plain); a browser can't
  // send another site's application/json here without a CORS preflight, which this server never grants.
  const guard = [csrf(), bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.text('too large\n', 413) })] as const;

  app.post('/events', ...guard, async (c) => {
    let body: unknown;
    try {
      body = JSON.parse(await c.req.text());
    } catch {
      return c.text('not JSON\n', 400);
    }
    const parsed = parseEvent(body);
    if (!parsed.ok) return c.text(`${parsed.error}\n`, 400);
    if (parsed.event.type === 'request') return c.text('request events come from the server\n', 400);
    accept(parsed.event);
    return c.body(null, 204);
  });

  // Text lines from the HLS Service Worker (spikes/sw-hls/sw.ts), kept as debug events until it
  // posts events itself.
  app.post('/log', ...guard, async (c) => {
    accept({ type: 'debug', src: 'log', line: (await c.req.text()).slice(0, 8192) });
    return c.body(null, 204);
  });

  app.get('/events', (c) =>
    streamSSE(c, async (stream) => {
      const listener = { stream, debug: c.req.query('debug') === '1' };
      for (const e of round) await stream.writeSSE({ data: JSON.stringify(e) });
      listeners.add(listener);
      stream.onAbort(() => {
        listeners.delete(listener);
      });
      while (!stream.aborted) {
        await stream.writeln(': ping\n');
        await stream.sleep(15_000);
      }
    }),
  );
  return { app, record: accept };
}
