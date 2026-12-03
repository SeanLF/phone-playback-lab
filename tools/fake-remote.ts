// A stand-in for the phone's remote page, to check the runner and the control plane without the phone:
// holds /ctl/events as www/remote.html does, tells the server its shell and screen as the remote does,
// and "loads" each test by posting its events, starting with the page's build, as ui/report.ts does.
//   LAB_PORT=47399 node tools/fake-remote.ts [--id phone] [--shell HASH] [--app HASH]
// The shell and the app default to the server's www/build.json, as if the remote had just loaded, and so does each
// test page's build (pages: HASH stands for a stale page). A page's fake=
// query says what the test does: fake=12000 makes a startup and five jumps over 12 s then test-done;
// fake=fail sends test-failed after 3 s; fake=hang sends nothing past its build (the runner times it out). Loading a
// page into a slot unloads what was there, as an iframe does: its pending events are dropped. A page asked
// for with frame=0 runs "without an iframe" by the remote's own rule (ui/slots.ts mount): refused with a
// test-failed, as the remote does, unless the fake remote is at /sws/remote.html (path) and alone; else
// run alone, its arm marked -frameless, and unmounted by whatever comes next. It answers the Mac's pings
// (POST /ctl/alive), as the remote does, until it goes silent: a phone whose network vanished without
// closing its stream. An `app` event naming another app than it runs swaps it as the remote's loader does
// (ui/remote-loader.ts): its pages unload, and it reports the new app (a remote with `update: false` ignores
// them, as one whose new app failed to load would). A `view` event is recorded in `views`. Prints every control message, and flags a test loaded over one still running. Tests
// use fakeRemote().
import { parseArgs } from 'node:util';
import type { LabEvent } from '../ui/events.ts';
import { type Go, mount, type Placement, placement } from '../ui/slots.ts';

type Screen = Extract<LabEvent, { type: 'screen' }>['state'];

const JUMPS = [600, 1200, 300, 1500, 900];

export interface FakeRemoteOptions {
  id?: string;
  // The remote's shell hash, and the build the test pages report (default: www/build.json's, read at each
  // load, as a fresh page would be).
  shell?: string;
  // The app it runs (default: www/build.json's); whether it takes the app the server announces (default: yes).
  app?: string;
  update?: boolean;
  pages?: string;
  // Where the remote page is (default /remote.html; /sws/remote.html can run tests without an iframe).
  path?: string;
  screen?: Screen;
  log?: (line: string) => void;
}

export interface FakeRemote {
  // Every control message received, in order.
  messages: Go[];
  // The screen turns off (hidden, as Safari reports a lock) or on with its wake lock (awake), or stays
  // on without one (unguarded). Turning off freezes the pages, as Safari does: their pending events are dropped.
  screen: (state: Screen) => Promise<void>;
  // Drops the control stream, as a phone losing its connection.
  close: () => void;
  // The app hashes it swapped to, in order.
  swaps: string[];
  // The screens (view events' JSON) the Mac sent it, in order.
  views: string[];
  // The phone's network vanishes (true) with its stream left open, as a suspended tunnel does: it stops
  // answering pings and sending events, and its pages' pending events are lost. false: it is back.
  silent: (on: boolean) => void;
}

export async function fakeRemote(server: string, o: FakeRemoteOptions): Promise<FakeRemote> {
  const id = o.id ?? 'phone';
  const log = o.log ?? (() => {});
  let silent = false;
  const built = async () =>
    (await (await fetch(`${server}/build.json`)).json()) as { build: string; shell: string; app: string };
  const emit = async (event: LabEvent) => {
    if (silent) return log(`event lost (silent): ${event.type}`);
    await fetch(`${server}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event),
    }).then(
      async (r) => {
        if (!r.ok) log(`event refused: ${r.status} ${await r.text().catch(() => '(body lost)')}`);
      },
      // The server stopped (a test ended): like a beacon, the event is lost.
      (e: unknown) => log(`event lost: ${e instanceof Error ? e.message : String(e)}`),
    );
  };
  const answer = () => {
    if (!silent)
      fetch(`${server}/ctl/alive?id=${id}`, { method: 'POST', headers: { origin: server } }).catch(() =>
        log('answer lost'),
      );
  };

  // What each slot shows: its test (null for any other page) and the timers that will send its events.
  interface Shown {
    slot: number;
    test: string | null;
    timers: NodeJS.Timeout[];
    over: boolean;
    frameless: boolean;
  }
  const shown = new Map<number, Shown>();
  const unload = (slot: number) => {
    for (const t of shown.get(slot)?.timers ?? []) clearTimeout(t);
    shown.delete(slot);
  };

  // Sends a test's events as its page would: its build first, then the rest on their timers.
  async function play(test: string, fake: string, state: Shown): Promise<void> {
    const build = o.pages ?? (await built().catch(() => null))?.build;
    // Unloaded meanwhile: an unloaded page sends nothing.
    if (shown.get(state.slot) !== state) return;
    if (build) await emit({ type: 'test-build', test, build });
    if (shown.get(state.slot) !== state) return;
    const later = (ms: number, event: LabEvent) =>
      state.timers.push(
        setTimeout(() => {
          if (event.type === 'test-done' || event.type === 'test-failed') state.over = true;
          void emit(event);
        }, ms),
      );
    if (fake === 'hang') return;
    if (fake === 'fail') {
      later(3000, { type: 'test-failed', test, reason: 'fake failure' });
      return;
    }
    const total = Number(fake) || 10_000;
    const step = total / (JUMPS.length + 1);
    later(0, { type: 'step-start', test, step: 'load' });
    const arm = state.frameless ? 'fake-frameless' : 'fake';
    later(step, { type: 'startup', test, arm, firstFrameMs: 400, clock: 'presented', duration: 1800, jumps: JUMPS });
    JUMPS.forEach((to, i) => {
      const jump = { type: 'jump', test, arm, to, ms: 500, advanceMs: 600, landed: to, stalled: false } as const;
      later(step * (i + 2), { ...jump, clock: 'presented', wasPaused: false, dropped: 0 });
    });
    // After the last jump, never with it: step * 6 can round past total, and a test-done sent first gets
    // the slot unloaded (as the runner does with tests at once), dropping that jump.
    later(step * (JUMPS.length + 1) + 1, { type: 'test-done', test });
  }

  const messages: Go[] = [];
  const swaps: string[] = [];
  const views: string[] = [];
  let app = o.app ?? (await built()).app;
  let screenState: Screen = o.screen ?? 'awake';
  const report = async () => {
    await emit({ type: 'remote', phone: id, shell: o.shell ?? (await built()).shell, app });
    await emit({ type: 'screen', phone: id, state: screenState });
  };
  // The announced app replaces the running one: the page is rebuilt (nothing in its slots), and the phone says so.
  async function swap(hash: string): Promise<void> {
    if (silent || o.update === false || hash === app) return;
    log(`app ${hash.slice(0, 9)}`);
    for (const slot of [...shown.keys()]) unload(slot);
    app = hash;
    swaps.push(hash);
    await report();
  }
  function load(msg: Go): void {
    messages.push(msg);
    log(`go ${JSON.stringify(msg)}`);
    if (msg.go === 'reload-remote') {
      void built().then(
        (b) => {
          app = o.app ?? b.app;
          return report();
        },
        () => log('reload: no build.json'),
      );
      return;
    }
    const at = placement(msg);
    if (!at) {
      log(`BAD message ${JSON.stringify(msg)}`);
      return;
    }
    go(msg.go, at);
  }

  // Shows a page placed `at` as the remote would: in a slot's frame, in its own document, or refused.
  function go(page: string, at: Placement): void {
    const url = new URL(page, 'http://x/');
    const test = url.searchParams.get('r');
    const before = shown.get(at.slot);
    if (before?.test && !before.over && test) log(`OVERLAP: ${test} loaded over ${before.test}, still running`);
    const how = mount(page, at, o.path ?? '/remote.html');
    // Whatever comes next unmounts a test running without an iframe.
    for (const [slot, was] of shown) if (was.frameless) unload(slot);
    if (how.kind === 'refused') {
      if (test) void emit({ type: 'test-failed', test, reason: how.why });
      return;
    }
    show(at, test, url.searchParams.get('fake') ?? '', how.kind === 'frameless');
  }

  // Loads a page into a slot, unloading what was there and any slot past the layout.
  function show(at: Placement, test: string | null, fake: string, frameless: boolean): void {
    for (const slot of [...shown.keys()]) if (slot === at.slot || slot >= at.of) unload(slot);
    const state: Shown = { slot: at.slot, test, timers: [], over: false, frameless };
    shown.set(at.slot, state);
    if (test) void play(test, fake, state);
  }

  const stop = new AbortController();
  const res = await fetch(`${server}/ctl/events?page=remote&id=${id}`, { signal: stop.signal });
  if (!res.ok || !res.body) throw new Error(`no control stream: ${res.status}`);
  log('connected');
  await report();
  const body = res.body;
  // The SSE event's name: messages carry pages; pings ask for an answer.
  let event = 'message';
  const read = (line: string) => {
    if (line === '') event = 'message';
    else if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (!line.startsWith('data:')) return;
    else if (event === 'ping') answer();
    // The server can stop (a test ended) while the swap reads build.json: the phone just stays as it is.
    else if (event === 'app') swap(line.slice(5).trim()).catch(() => log('swap: server gone'));
    else if (event === 'view') views.push(line.slice(5).trim());
    else if (!silent) load(JSON.parse(line.slice(5)) as Go);
  };
  void (async () => {
    let buffer = '';
    try {
      for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) read(line);
      }
    } catch {
      /* closed */
    }
    log('disconnected');
  })();

  return {
    messages,
    swaps,
    views,
    async screen(state) {
      if (state === 'hidden') for (const slot of [...shown.keys()]) unload(slot);
      screenState = state;
      await emit({ type: 'screen', phone: id, state });
    },
    close: () => stop.abort(),
    silent(on) {
      if (on) for (const slot of [...shown.keys()]) unload(slot);
      silent = on;
    },
  };
}

if (import.meta.main) {
  const server = `http://127.0.0.1:${process.env['LAB_PORT'] || 47099}`;
  const { values } = parseArgs({
    options: { id: { type: 'string', default: 'phone' }, shell: { type: 'string' }, app: { type: 'string' } },
  });
  const t0 = Date.now();
  await fakeRemote(server, {
    id: values.id,
    ...(values.shell ? { shell: values.shell } : {}),
    ...(values.app ? { app: values.app } : {}),
    log: (line) => console.log(`+${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${line}`),
  });
}
