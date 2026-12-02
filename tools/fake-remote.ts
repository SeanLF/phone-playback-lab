// A stand-in for the phone's remote page, to check the runner and the control plane without the phone:
// holds /ctl/events as www/remote.html does, tells the server its build and screen as the remote does,
// and "loads" each test by posting its events.
//   LAB_PORT=47399 node tools/fake-remote.ts [--id phone] [--build COMMIT]
// --build defaults to the server's www/build.json, as if the remote had just loaded. A page's fake=
// query says what the test does: fake=12000 makes a startup and five jumps over 12 s then test-done;
// fake=fail sends test-failed after 3 s; fake=hang sends nothing (the runner times it out). Loading a
// page into a slot unloads what was there, as an iframe does: its pending events are dropped. Prints
// every control message, and flags a test loaded over one still running. Tests use fakeRemote().
import { parseArgs } from 'node:util';
import type { LabEvent } from '../ui/events.ts';
import { type Go, placement } from '../ui/slots.ts';

type Screen = Extract<LabEvent, { type: 'screen' }>['state'];

const JUMPS = [600, 1200, 300, 1500, 900];

export interface FakeRemoteOptions {
  id?: string;
  build: string;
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
}

export async function fakeRemote(server: string, o: FakeRemoteOptions): Promise<FakeRemote> {
  const id = o.id ?? 'phone';
  const log = o.log ?? (() => {});
  const emit = (event: LabEvent) =>
    fetch(`${server}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event),
    }).then(async (r) => {
      if (!r.ok) log(`event refused: ${r.status} ${await r.text()}`);
    });

  // What each slot shows: its test (null for any other page) and the timers that will send its events.
  interface Shown {
    test: string | null;
    timers: NodeJS.Timeout[];
    over: boolean;
  }
  const shown = new Map<number, Shown>();
  const unload = (slot: number) => {
    for (const t of shown.get(slot)?.timers ?? []) clearTimeout(t);
    shown.delete(slot);
  };

  // Schedules a test's events as its page would send them.
  function play(test: string, fake: string, state: Shown): void {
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
    const arm = 'fake';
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
  function load(msg: Go): void {
    messages.push(msg);
    log(`go ${JSON.stringify(msg)}`);
    if (msg.go === 'reload-remote') {
      void emit({ type: 'page', phone: id, build: o.build });
      return;
    }
    const at = placement(msg);
    if (!at) {
      log(`BAD message ${JSON.stringify(msg)}`);
      return;
    }
    const url = new URL(msg.go, 'http://x/');
    const test = url.searchParams.get('r');
    const before = shown.get(at.slot);
    if (before?.test && !before.over && test) log(`OVERLAP: ${test} loaded over ${before.test}, still running`);
    show(at, test, url.searchParams.get('fake') ?? '');
  }

  // Loads a page into a slot, unloading what was there and any slot past the layout.
  function show(at: { slot: number; of: number }, test: string | null, fake: string): void {
    for (const slot of [...shown.keys()]) if (slot === at.slot || slot >= at.of) unload(slot);
    const state: Shown = { test, timers: [], over: false };
    shown.set(at.slot, state);
    if (test) play(test, fake, state);
  }

  const stop = new AbortController();
  const res = await fetch(`${server}/ctl/events?page=remote&id=${id}`, { signal: stop.signal });
  if (!res.ok || !res.body) throw new Error(`no control stream: ${res.status}`);
  log('connected');
  await emit({ type: 'page', phone: id, build: o.build });
  await emit({ type: 'screen', phone: id, state: o.screen ?? 'awake' });
  const body = res.body;
  void (async () => {
    let buffer = '';
    try {
      for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) if (line.startsWith('data:')) load(JSON.parse(line.slice(5)) as Go);
      }
    } catch {
      /* closed */
    }
    log('disconnected');
  })();

  return {
    messages,
    async screen(state) {
      if (state === 'hidden') for (const slot of [...shown.keys()]) unload(slot);
      await emit({ type: 'screen', phone: id, state });
    },
    close: () => stop.abort(),
  };
}

if (import.meta.main) {
  const server = `http://127.0.0.1:${process.env['LAB_PORT'] || 47099}`;
  const { values } = parseArgs({ options: { id: { type: 'string', default: 'phone' }, build: { type: 'string' } } });
  const build = values.build ?? ((await (await fetch(`${server}/build.json`)).json()) as { build: string }).build;
  const t0 = Date.now();
  await fakeRemote(server, {
    id: values.id,
    build,
    log: (line) => console.log(`+${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${line}`),
  });
}
