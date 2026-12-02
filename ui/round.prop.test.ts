// Model-based test of the round fold (round.ts) as a page uses it: events reach the server out of order (beacons
// race), the server restarts and forgets the round's plan, and the page's stream drops and reconnects, getting the
// server's copy of the round again. Whatever the path, the page's state must be what folding every event the
// server took, in the order they happened, gives.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { LabEvent } from './events.ts';
import { type RoundState, reduce } from './round.ts';

type Timed = LabEvent & { at: string };

// One test's events as they happen: run.ts starts it, the page reports its load and its jumps, then it ends.
const testScript = (test: string) =>
  fc
    .record({
      firstFrameMs: fc.option(fc.integer({ min: 1, max: 9000 })),
      // Targets repeat on purpose: stops() pairs reports with them by target.
      targets: fc.array(fc.constantFrom(300, 600, 900), { maxLength: 4 }),
      reported: fc.nat(),
      jumpMs: fc.array(fc.option(fc.integer({ min: 1, max: 9000 })), { minLength: 4, maxLength: 4 }),
      end: fc.constantFrom('done', 'failed', 'running'),
      agoMs: fc.integer({ min: 0, max: 500 }),
    })
    .map(({ firstFrameMs, targets, reported, jumpMs, end, agoMs }): LabEvent[] => {
      const made = end === 'done' ? targets.length : reported % (targets.length + 1);
      return [
        { type: 'test-start', test },
        { type: 'step-start', test, step: 'load', agoMs },
        { type: 'startup', test, arm: 'x', firstFrameMs, clock: 'presented', duration: 1800, jumps: targets },
        ...targets.slice(0, made).flatMap((to, i): LabEvent[] => {
          const ms = jumpMs[i] ?? null;
          return [
            { type: 'step-start', test, step: 'jump', jump: i + 1 },
            {
              type: 'jump',
              test,
              arm: 'x',
              to,
              ms,
              advanceMs: ms === null ? null : ms + 100,
              landed: to,
              stalled: ms === null,
              clock: 'presented',
              wasPaused: false,
              dropped: 0,
            },
          ];
        }),
        ...(end === 'done'
          ? [{ type: 'test-done', test } as const]
          : end === 'failed'
            ? [{ type: 'test-failed', test, reason: 'timed out' } as const]
            : []),
      ];
    });

// The round in the order things happened, each event stamped as the server would.
const round = fc
  .integer({ min: 1, max: 3 })
  .chain((n) => fc.tuple(...['a', 'b', 'c'].slice(0, n).map(testScript)))
  .map((scripts): Timed[] => {
    const tests = scripts.map((_, i) => ({ test: 'abc'[i] ?? '', page: 'p', label: 'L' }));
    const events: LabEvent[] = [{ type: 'plan', round: 'r', label: 'R', tests }, ...scripts.flat()];
    return events.map((e, i) => ({ ...e, at: new Date(Date.UTC(2026, 11, 2, 18, 0, i)).toISOString() }));
  });

interface Model {
  /** The round's events, in the order they happened. */
  clean: Timed[];
  /** Indexes into clean of the events the server took. */
  taken: Set<number>;
  /** Whether the page's stream is open. */
  connected: boolean;
}
interface Real {
  /** The server's copy of the round (server/events.ts's `round`): what a new stream replays. */
  server: Timed[];
  page: RoundState | null;
}

// What may be sent next: the plan first; a test's own events only after run.ts has started it (it posts test-start
// before sending the phone to the page); a test's jumps in order (one page sends them one after another).
function sendable(m: Readonly<Model>): number[] {
  if (!m.taken.has(0)) return [0];
  const started = new Set(m.clean.flatMap((e, i) => (m.taken.has(i) && e.type === 'test-start' ? [e.test] : [])));
  const jumpNext = new Set<string>();
  const out: number[] = [];
  m.clean.forEach((e, i) => {
    if (m.taken.has(i) || e.type === 'plan' || e.type === 'debug' || e.type === 'request' || !('test' in e)) return;
    if (e.type !== 'test-start' && !started.has(e.test)) return;
    if (e.type === 'jump') {
      if (jumpNext.has(e.test)) return;
      jumpNext.add(e.test);
    }
    out.push(i);
  });
  return out;
}

const fold = (events: Timed[]) => events.reduce<RoundState | null>(reduce, null);
// The page holds what folding every event the server took, in the order they happened, gives.
const expectPage = (m: Readonly<Model>, r: Real) =>
  expect(r.page).toEqual(fold(m.clean.filter((_, i) => m.taken.has(i))));
// A page folds its own copy of each event, as it parses each from the stream.
const deliver = (r: Real, e: Timed) => {
  r.page = reduce(r.page, structuredClone(e));
};

// One event reaches the server (a pick among those that may be sent next), and the page if its stream is open.
class Send implements fc.Command<Model, Real> {
  readonly pick: number;
  constructor(pick: number) {
    this.pick = pick;
  }
  check = (m: Readonly<Model>) => sendable(m).length > 0;
  run(m: Model, r: Real): void {
    const options = sendable(m);
    const i = options[this.pick % options.length] ?? 0;
    const e = m.clean[i] as Timed;
    m.taken.add(i);
    if (e.type === 'plan') r.server = [];
    r.server.push(e);
    if (m.connected) {
      deliver(r, e);
      expectPage(m, r);
    }
  }
  toString = () => `send(${this.pick})`;
}

// The page's stream drops (a Wi-Fi blip, the phone locking).
class Drop implements fc.Command<Model, Real> {
  check = (m: Readonly<Model>) => m.connected;
  run(m: Model): void {
    m.connected = false;
  }
  toString = () => 'drop';
}

// The lead restarts the server: its copy of the round is gone, and the page's stream drops with it. Only while the
// page is connected: what a page missed before a restart is gone for good (the server doesn't reload its round
// from the log, #24), which no fold can repair.
class Restart implements fc.Command<Model, Real> {
  check = (m: Readonly<Model>) => m.connected;
  run(m: Model, r: Real): void {
    r.server = [];
    m.connected = false;
  }
  toString = () => 'restart';
}

// The page's EventSource reconnects and gets the server's copy of the round, then the live stream.
class Reconnect implements fc.Command<Model, Real> {
  check = (m: Readonly<Model>) => !m.connected;
  run(m: Model, r: Real): void {
    for (const e of r.server) deliver(r, e);
    m.connected = true;
    expectPage(m, r);
  }
  toString = () => 'reconnect';
}

const commands = fc.commands(
  [fc.nat().map((n) => new Send(n)), fc.constant(new Drop()), fc.constant(new Restart()), fc.constant(new Reconnect())],
  { size: '+1' },
);

describe('round fold, as a page sees it', () => {
  it('after sends out of order, drops, server restarts and reconnects, holds what the clean sequence folds to', () => {
    fc.assert(
      fc.property(round, commands, (clean, cmds) => {
        const setup = () => ({
          model: { clean, taken: new Set<number>(), connected: true },
          real: { server: [], page: null },
        });
        fc.modelRun(setup, [...cmds, new Reconnect()]);
      }),
    );
  });
});
