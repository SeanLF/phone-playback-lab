// The lab's event log: POST /events validates one event (ui/events.ts), stamps it, appends it to a
// JSONL file and re-broadcasts it to every GET /events stream (Server-Sent Events). A new stream
// first gets the current round's events, so a page opened mid-round catches up. Debug and request events
// are stored but only streamed with ?debug=1: the phone's stream stays quiet while it measures. Events
// the server itself observes or decides (requests, connections, the round's plan and test starts) come
// in through record; POST /events refuses them. subscribe hands every stored event to the server's own
// listeners (the phones' state, the round runner).
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { csrf } from 'hono/csrf';
import { type SSEStreamingApi, streamSSE } from 'hono/streaming';
import { type Device, type LabEvent, parseEvent, type Stored } from '../ui/events.ts';

interface Listener {
  stream: SSEStreamingApi;
  debug: boolean;
}

// Debug and request events: kept in the file, streamed only to ?debug=1 listeners, not part of the round.
const quiet = (e: LabEvent) => e.type === 'debug' || e.type === 'request';
const SERVER_ONLY = new Set<LabEvent['type']>(['request', 'connection', 'plan', 'test-start', 'test-interrupted']);
const stamp = (event: LabEvent, device: Device | undefined): Stored => ({
  ...event,
  at: new Date().toISOString(),
  ...(device && { device }),
});

export interface Events {
  app: Hono;
  record: (event: LabEvent) => Stored;
  subscribe: (fn: (event: Stored) => void) => () => void;
  tagWith: (deviceOf: (event: LabEvent) => Device | undefined) => void;
}

export function eventRoutes(file: string): Events {
  mkdirSync(dirname(file), { recursive: true });
  const listeners = new Set<Listener>();
  const subscribers = new Set<(event: Stored) => void>();
  let round: Stored[] = [];
  let deviceOf: (event: LabEvent) => Device | undefined = () => undefined;

  const accept = (event: LabEvent): Stored => {
    const stored = stamp(event, deviceOf(event));
    appendFileSync(file, `${JSON.stringify(stored)}\n`);
    if (event.type === 'plan') round = [];
    if (!quiet(event)) round.push(stored);
    const data = JSON.stringify(stored);
    for (const l of listeners)
      if (l.debug || !quiet(event)) l.stream.writeSSE({ data }).catch(() => listeners.delete(l));
    // A listener's bug must not lose the event for the others, nor fail the page that sent it.
    for (const fn of subscribers)
      try {
        fn(stored);
      } catch (error) {
        console.error('event listener failed:', error);
      }
    return stored;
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
    if (SERVER_ONLY.has(parsed.event.type)) return c.text(`${parsed.event.type} events come from the server\n`, 400);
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
  const subscribe = (fn: (event: Stored) => void) => {
    subscribers.add(fn);
    return () => {
      subscribers.delete(fn);
    };
  };
  return {
    app,
    record: accept,
    subscribe,
    tagWith: (read) => {
      deviceOf = read;
    },
  };
}
