// A stand-in for the phone's remote page, to check tools/run.ts's scheduling without the phone:
// holds /ctl/events as www/remote.html does and "loads" each test by posting its events.
//   LAB_PORT=47199 node tools/fake-remote.ts
// A page's fake= query says what the test does: fake=12000 makes a startup and five jumps over 12 s
// then test-done; fake=fail sends test-failed after 3 s; fake=hang sends nothing (run.ts times it
// out). Loading a page into a slot unloads what was there, as an iframe does: its pending events are
// dropped. Prints every control message, and flags a test loaded over one still running.
import type { LabEvent } from '../ui/events.ts';
import { type Go, placement } from '../ui/slots.ts';

const SERVER = `http://127.0.0.1:${process.env['LAB_PORT'] || 47099}`;
const JUMPS = [600, 1200, 300, 1500, 900];
const t0 = Date.now();
const log = (line: string) => console.log(`+${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${line}`);

const emit = (event: LabEvent) =>
  fetch(`${SERVER}/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  }).then((r) => {
    if (!r.ok) log(`event refused: ${r.status}`);
  });

// What each slot shows: its test (null for any other page) and the timers that will send its events.
interface Shown {
  test: string | null;
  timers: NodeJS.Timeout[];
  over: boolean;
}
const shown = new Map<number, Shown>();

function load(msg: Go): void {
  const at = placement(msg);
  if (!at) {
    log(`BAD message ${JSON.stringify(msg)}`);
    return;
  }
  const before = shown.get(at.slot);
  for (const [slot, gone] of shown)
    if (slot === at.slot || slot >= at.of) {
      for (const t of gone.timers) clearTimeout(t);
      shown.delete(slot);
    }
  const url = new URL(msg.go, 'http://x/');
  const test = url.searchParams.get('r');
  log(`go ${JSON.stringify(msg)}`);
  if (before?.test && !before.over && test) log(`OVERLAP: ${test} loaded over ${before.test}, still running`);
  const state: Shown = { test, timers: [], over: false };
  shown.set(at.slot, state);
  if (test) play(test, url.searchParams.get('fake') ?? '', state);
}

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
  later(total, { type: 'test-done', test });
}

const res = await fetch(`${SERVER}/ctl/events?page=remote&id=phone`);
if (!res.ok || !res.body) throw new Error(`no control stream: ${res.status}`);
log('connected');
let buffer = '';
for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';
  for (const line of lines) if (line.startsWith('data:')) load(JSON.parse(line.slice(5)) as Go);
}
