// The phones' remotes (www/remote.html, ui/remote-loader.ts, ui/remote-app.ts). Each holds a control stream (GET /events here,
// Server-Sent Events) that the Mac sends pages down, as { go } messages (ui/slots.ts). What each phone
// last told us is its state: connected (recorded as connection events), its screen and the hash of its
// remote loader's and app's built files (screen and remote events it posts to /events).
//
// Each stream is also told the current app hash, as an `app` event (data: the hash): when it opens, and
// whenever www/build.json's app changes (re-read at each ping, so within pingMs of a build). The remote's
// loader swaps its app for that version without reloading (ui/remote-loader.ts). A `view` event (the screen
// shown between tests, server/screens.ts) is sent when a stream opens and whenever the screen changes.
//
// Connected means a stream is open and the phone answered within silentMs. A stream's socket stays open
// when the phone's network vanishes (round base3: its Tailscale tunnel suspended), so every pingMs the Mac
// sends each stream a `ping` event, and the remote answers with a beacon to POST /alive; its screen and
// remote events count as answers too. A phone silent for silentMs is not connected (a 'silent' connection
// event) until it answers again ('open').
import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { Hono } from 'hono';
import { csrf } from 'hono/csrf';
import { type SSEStreamingApi, streamSSE } from 'hono/streaming';
import type { LabEvent, Stored } from '../ui/events.ts';
import type { Go } from '../ui/slots.ts';
import { MAX_VIEW_BYTES } from '../ui/view-spec.ts';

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
  // The hash of the app it runs, as last reported; null until it reports.
  app: string | null;
  // How long since it last answered, in ms, while it has a stream open; null without one.
  quietMs: number | null;
}

export interface Heartbeat {
  pingMs: number;
  silentMs: number;
}

// A ping every 3 s; three missed in a row (and a beacon's delay) is 10 s.
export const HEARTBEAT: Heartbeat = { pingMs: 3000, silentMs: 10_000 };
const WRITE_TIMEOUT_MS = 2000;

interface Client {
  id: string;
  stream: SSEStreamingApi;
  // The request's socket under the Node server (absent for app.request in tests).
  socket: Socket | undefined;
  // The app hash this stream was last told.
  told: string | null;
  // The view (JSON) this stream was last sent.
  shown: string | null;
}

// What a phone is sent: a page for one of its slots, or 'reload-remote' to reload the remote itself.
type Message = Go | { go: 'reload-remote' };

export interface Phones {
  routes: Hono;
  get: (id: string) => PhoneState | undefined;
  list: () => PhoneState[];
  // Sends to phone `to` ('all': every phone); counts a phone once any of its streams gets the message.
  send: (to: string, msg: Message) => Promise<number>;
  // Tells phone `to` the app hash now, whether or not it was told before; counts a phone once any of its
  // streams gets it.
  announce: (to: string, app: string) => Promise<number>;
  // Feeds the phones' own events (screen, remote) into their state.
  observe: (e: Stored) => void;
  // Sends every stream the screen it shows between tests (a `view` event, ui/view-spec.ts), unless it has it already.
  showView: (json: string) => Promise<void>;
}

type Kept = Omit<PhoneState, 'quietMs'>;

// app: the app hash www/build.json holds now (null: no build).
export function phones(
  record: (e: LabEvent) => void,
  beat: Heartbeat = HEARTBEAT,
  app: () => string | null = () => null,
  // Whether no round is running.
  idle: () => boolean = () => true,
  // The screen now, as JSON, sent to each stream when it opens.
  screen: () => string | null = () => null,
): Phones {
  const clients = new Set<Client>();
  const states = new Map<string, Kept>();
  // When each phone last answered (Date.now()).
  const heard = new Map<string, number>();
  const state = (id: string): Kept => {
    let s = states.get(id);
    if (!s) {
      s = { id, ua: '?', connected: false, since: null, screen: null, shell: null, app: null };
      states.set(id, s);
    }
    return s;
  };
  const streaming = (id: string) => [...clients].some((k) => k.id === id);
  const isSilent = (id: string) => Date.now() - (heard.get(id) ?? 0) >= beat.silentMs;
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
    if (!s?.connected || !isSilent(id)) return;
    s.connected = false;
    record({ type: 'connection', phone: id, state: 'silent' });
  };

  async function write({ stream, socket }: Client, send: () => Promise<unknown>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        send(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Control stream write timed out.')), WRITE_TIMEOUT_MS);
        }),
      ]);
      // Hono's writer also resolves when cancellation unblocks a write.
      if (stream.aborted || stream.closed) throw new Error('Control stream closed.');
    } catch (e) {
      // abort() only flags the stream; the response stays open behind the blocked write, and the phone's
      // EventSource would never see a close. A plain destroy() still delivers the queued backlog before its
      // FIN, which a slow phone reads only after it drains; an RST reaches it at once, so it reconnects.
      stream.abort();
      socket?.resetAndDestroy();
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  // Sends a stream the app hash now, unless it was told that one already (again: even then).
  async function tell(client: Client, again: boolean, hash = app()): Promise<void> {
    if (!hash || (!again && client.told === hash)) return;
    client.told = hash;
    await write(client, () => client.stream.writeSSE({ event: 'app', data: hash })).catch(() => {});
  }

  // Sends a stream the screen, unless it has that one; one over the cap is never sent.
  async function showTo(client: Client, json: string | null): Promise<void> {
    if (json === null || client.shown === json) return;
    if (Buffer.byteLength(json) > MAX_VIEW_BYTES) {
      console.error(`view over ${MAX_VIEW_BYTES} bytes not sent`);
      return;
    }
    client.shown = json;
    await write(client, () => client.stream.writeSSE({ event: 'view', data: json })).catch(() => {});
  }

  const routes = new Hono();
  routes.get('/events', (c) => {
    const ua = /iPhone|Macintosh/.exec(c.req.header('user-agent') ?? '')?.[0] ?? '?';
    const id = c.req.query('id') ?? (ua === 'iPhone' ? 'phone' : 'mac');
    return streamSSE(c, async (stream) => {
      const client: Client = {
        id,
        stream,
        socket: (c.env as { incoming?: IncomingMessage } | undefined)?.incoming?.socket,
        told: null,
        shown: null,
      };
      clients.add(client);
      const s = state(id);
      Object.assign(s, { ua, since: new Date().toISOString().slice(11, 19) });
      // Check before the new stream refreshes the heartbeat. Its registration keeps the phone's state
      // intact while aborting older streams.
      if (isSilent(id)) {
        for (const older of clients) {
          if (older !== client && older.id === id) older.stream.abort();
        }
      }
      // Opening a stream is an answer.
      answered(id);
      // On a timer of its own, not after each write: a write to a vanished peer may never finish.
      const timer = setInterval(() => {
        listen(id);
        void write(client, () => stream.writeSSE({ event: 'ping', data: '' })).catch(() => {});
        // Not while a round runs: a swap closes the stream and would cut its test. The first ping after it tells.
        if (idle()) void tell(client, false);
      }, beat.pingMs);
      stream.onAbort(() => {
        clearInterval(timer);
        clients.delete(client);
        if (streaming(id)) return;
        // With no stream left, what it said about its screen and shell no longer holds.
        Object.assign(s, { connected: false, since: null, screen: null, shell: null, app: null });
        record({ type: 'connection', phone: id, state: 'closed' });
      });
      // The stream stays open until the phone (or the server) closes it.
      const closed = new Promise<void>((resolve) => stream.onAbort(resolve));
      // A first line, so the response's headers go now and the remote's EventSource opens.
      await write(client, () => stream.writeln(': open\n')).catch(() => {});
      await tell(client, false);
      await showTo(client, screen());
      await closed;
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
      const data = JSON.stringify(msg);
      const targets = new Map<string, Promise<void>[]>();
      for (const client of clients) {
        if (to !== 'all' && client.id !== to) continue;
        const sent = write(client, () => client.stream.writeSSE({ data }));
        const peers = targets.get(client.id);
        if (peers) peers.push(sent);
        else targets.set(client.id, [sent]);
      }
      const sent = await Promise.allSettled([...targets.values()].map((peers) => Promise.any(peers)));
      return sent.filter((r) => r.status === 'fulfilled').length;
    },
    async announce(to, hash) {
      const sent = [...clients].filter((k) => k.id === to).map((k) => tell(k, true, hash).then(() => k));
      return (await Promise.all(sent)).filter((k) => !k.stream.aborted && !k.stream.closed).length;
    },
    async showView(json) {
      await Promise.all([...clients].map((k) => showTo(k, json)));
    },
    // Only the word of a phone with a stream open counts: a beacon that lands after its stream closed
    // (the 'hidden' sent as the screen locks) must not stand for it once it reconnects. It is an answer.
    observe(e) {
      const s = e.type === 'screen' || e.type === 'remote' ? states.get(e.phone) : undefined;
      if (!s || !streaming(s.id)) return;
      answered(s.id);
      if (e.type === 'screen') s.screen = e.state;
      if (e.type === 'remote') Object.assign(s, { shell: e.shell, app: e.app });
    },
  };
}
