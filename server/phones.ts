// The phones' remotes (www/remote.html, ui/remote.ts). Each holds a control stream (GET /events here,
// Server-Sent Events) that the Mac sends pages down, as { go } messages (ui/slots.ts). What each phone
// last told us is its state: connected (recorded as connection events), its screen and the hash of its
// remote's own built files (screen and remote events it posts to /events).
//
// Connected means a stream is open and the phone answered within silentMs. A stream's socket stays open
// when the phone's network vanishes (round base3: its Tailscale tunnel suspended), so every pingMs the Mac
// sends each stream a `ping` event, and the remote answers with a beacon to POST /alive; its screen and
// remote events count as answers too. A phone silent for silentMs is not connected (a 'silent' connection
// event) until it answers again ('open').
import { Hono } from 'hono';
import { csrf } from 'hono/csrf';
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
  // How long since it last answered, in ms, while it has a stream open; null without one.
  quietMs: number | null;
}

export interface Heartbeat {
  pingMs: number;
  silentMs: number;
}

// A ping every 3 s; three missed in a row (and a beacon's delay) is 10 s.
export const HEARTBEAT: Heartbeat = { pingMs: 3000, silentMs: 10_000 };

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

type Kept = Omit<PhoneState, 'quietMs'>;

export function phones(record: (e: LabEvent) => void, beat: Heartbeat = HEARTBEAT): Phones {
  const clients = new Set<Client>();
  const states = new Map<string, Kept>();
  // When each phone last answered (Date.now()).
  const heard = new Map<string, number>();
  const state = (id: string): Kept => {
    let s = states.get(id);
    if (!s) {
      s = { id, ua: '?', connected: false, since: null, screen: null, shell: null };
      states.set(id, s);
    }
    return s;
  };
  const streaming = (id: string) => [...clients].some((k) => k.id === id);
  const view = (s: Kept): PhoneState => {
    const at = heard.get(s.id);
    return { ...s, quietMs: streaming(s.id) && at !== undefined ? Date.now() - at : null };
  };
  // The phone answered: with a stream open, it is connected again.
  const answered = (id: string) => {
    heard.set(id, Date.now());
    const s = states.get(id);
    if (!s || s.connected || !streaming(id)) return;
    s.connected = true;
    record({ type: 'connection', phone: id, state: 'open' });
  };
  // Checked at each ping: a phone silent for silentMs is not connected.
  const listen = (id: string) => {
    const s = states.get(id);
    if (!s?.connected || Date.now() - (heard.get(id) ?? 0) < beat.silentMs) return;
    s.connected = false;
    record({ type: 'connection', phone: id, state: 'silent' });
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
      // Opening a stream is an answer.
      answered(id);
      // On a timer of its own, not after each write: a write to a vanished peer may never finish.
      const timer = setInterval(() => {
        listen(id);
        stream.writeSSE({ event: 'ping', data: '' }).catch(() => {});
      }, beat.pingMs);
      stream.onAbort(() => {
        clearInterval(timer);
        clients.delete(client);
        if (streaming(id)) return;
        // With no stream left, what it said about its screen and shell no longer holds.
        Object.assign(s, { connected: false, since: null, screen: null, shell: null });
        record({ type: 'connection', phone: id, state: 'closed' });
      });
      // A first line, so the response's headers go now and the remote's EventSource opens.
      await stream.writeln(': open\n');
      // The stream stays open until the phone (or the server) closes it.
      await new Promise<void>((resolve) => stream.onAbort(resolve));
    });
  });

  // The remote's answer to a ping: a beacon with no body, so no Content-Type. Hono's CSRF check treats that
  // as text/plain and lets it through on Sec-Fetch-Site: same-origin or a same-origin Origin, as the remote's
  // beacons send; another site's can't mark a phone alive.
  routes.post('/alive', csrf(), (c) => {
    const id = c.req.query('id');
    if (id) answered(id);
    return c.body(null, 204);
  });

  return {
    routes,
    get: (id) => {
      const s = states.get(id);
      return s && view(s);
    },
    list: () => [...states.values()].map(view),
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
    // Only the word of a phone with a stream open counts: a beacon that lands after its stream closed
    // (the 'hidden' sent as the screen locks) must not stand for it once it reconnects. It is an answer.
    observe(e) {
      const s = e.type === 'screen' || e.type === 'remote' ? states.get(e.phone) : undefined;
      if (!s || !streaming(s.id)) return;
      answered(s.id);
      if (e.type === 'screen') s.screen = e.state;
      if (e.type === 'remote') s.shell = e.shell;
    },
  };
}
