// The phones' remotes (www/remote.html, ui/remote.ts). Each holds a control stream (GET /events here,
// Server-Sent Events) that the Mac sends pages down, as { go } messages (ui/slots.ts). What each phone
// last told us is its state: connected (from its streams, recorded as connection events), its screen
// and the hash of its remote's own built files (screen and remote events it posts to /events).
import { Hono } from 'hono';
import { type SSEStreamingApi, streamSSE } from 'hono/streaming';
import type { LabEvent, Stored } from '../ui/events.ts';
import type { Go } from '../ui/slots.ts';

type Screen = Extract<LabEvent, { type: 'screen' }>['state'];

export interface PhoneState {
  id: string;
  // iPhone or Macintosh, from the stream's User-Agent.
  ua: string;
  connected: boolean;
  // When its current stream opened (HH:MM:SS), or null.
  since: string | null;
  // As last reported; null until it reports.
  screen: Screen | null;
  shell: string | null;
}

interface Client {
  id: string;
  stream: SSEStreamingApi;
}

// What a phone is sent: a page for one of its slots, or 'reload-remote' to reload the remote itself.
type Message = Go | { go: 'reload-remote' };

export interface Phones {
  routes: Hono;
  get: (id: string) => PhoneState | undefined;
  list: () => PhoneState[];
  // Sends to every stream of phone `to` ('all': every phone); resolves to how many streams got it.
  send: (to: string, msg: Message) => Promise<number>;
  // Feeds the phones' own events (screen, remote) into their state.
  observe: (e: Stored) => void;
}

export function phones(record: (e: LabEvent) => void): Phones {
  const clients = new Set<Client>();
  const states = new Map<string, PhoneState>();
  const state = (id: string): PhoneState => {
    let s = states.get(id);
    if (!s) {
      s = { id, ua: '?', connected: false, since: null, screen: null, shell: null };
      states.set(id, s);
    }
    return s;
  };

  const routes = new Hono();
  routes.get('/events', (c) => {
    const ua = /iPhone|Macintosh/.exec(c.req.header('user-agent') ?? '')?.[0] ?? '?';
    const id = c.req.query('id') ?? (ua === 'iPhone' ? 'phone' : 'mac');
    return streamSSE(c, async (stream) => {
      const client: Client = { id, stream };
      clients.add(client);
      const s = state(id);
      Object.assign(s, { ua, since: new Date().toISOString().slice(11, 19) });
      if (!s.connected) {
        s.connected = true;
        record({ type: 'connection', phone: id, state: 'open' });
      }
      stream.onAbort(() => {
        clients.delete(client);
        if ([...clients].some((k) => k.id === id)) return;
        // With no stream left, what it said about its screen and shell no longer holds.
        Object.assign(s, { connected: false, since: null, screen: null, shell: null });
        record({ type: 'connection', phone: id, state: 'closed' });
      });
      while (!stream.aborted) {
        await stream.writeln(': ping\n');
        await stream.sleep(15_000);
      }
    });
  });

  return {
    routes,
    get: (id) => states.get(id),
    list: () => [...states.values()],
    async send(to, msg) {
      const targets = [...clients].filter((k) => to === 'all' || k.id === to);
      const data = JSON.stringify(msg);
      const sent = await Promise.all(
        targets.map((k) =>
          k.stream.writeSSE({ data }).then(
            () => true,
            () => false,
          ),
        ),
      );
      return sent.filter(Boolean).length;
    },
    // Only a connected phone's word counts: a beacon that lands after its stream closed (the 'hidden'
    // sent as the screen locks) must not stand for it once it reconnects.
    observe(e) {
      const s = e.type === 'screen' || e.type === 'remote' ? states.get(e.phone) : undefined;
      if (!s?.connected) return;
      if (e.type === 'screen') s.screen = e.state;
      if (e.type === 'remote') s.shell = e.shell;
    },
  };
}
