// Runs a round of test pages on a phone, in plan order, up to `concurrency` at once (server/schedule.ts),
// inside the server, so abort always reaches it. A test ends with its page's test-done or test-failed, or
// after pageTimeoutMs. If the phone's screen goes off or its remote disconnects, the running tests are
// recorded as interrupted and re-queued at the end, and nothing starts until the phone is back (or the
// round fails after wakeTimeoutMs). However a round ends, the link is cleared and the phone idled.
import { randomBytes } from 'node:crypto';
import type { LabEvent, Stored } from '../ui/events.ts';
import type { Summary } from '../ui/results-data.ts';
import type { Link } from './files.ts';
import { preflight, type Refusal } from './preflight.ts';
import type { Finished, RunnerDeps, Spec } from './runner-types.ts';
import { type Decision, decide, ended, type Slots, slots, started } from './schedule.ts';

// The simulated bad link: 300–450 ms per request, 15 Mbit/s per response.
export const SIM: Link = { delayMs: 300, jitterMs: 150, slowPct: 0, bwKbps: 15_000 };
const CLEAR: Link = { delayMs: 0, jitterMs: 0, slowPct: 0, bwKbps: 0 };

type Queued = Spec['pages'][number] & { test: string };

interface Run {
  id: string;
  spec: Spec;
  // Every test the round will run, in order; a retry is appended. Slots index into it.
  queue: Queued[];
  slots: Slots;
  running: Map<string, { slot: number; deadline: number }>;
  events: Stored[];
  // Since when the phone hasn't been ready (connected, screen kept on); null while it is.
  pausedAt: number | null;
  aborted: boolean;
  poke: () => void;
  // How each test that left `running` ended: done, failed: why, or interrupted: why.
  outcomes: Map<string, string>;
  // Stops listening to events: from then on, nothing that happens is this round's.
  unsubscribe: () => void;
  // For its results: the commit its pages were built from, and the phone's device class.
  commit: string;
  device: Finished['device'];
}

interface Last {
  id: string;
  name: string;
  outcome: 'done' | 'failed' | 'aborted';
  why: string | null;
  summary: Summary[];
  // Where its results were banked (results/<id>), or why they weren't.
  bank: string | null;
}

const newTest = (n: number) => `t${n}-${randomBytes(3).toString('hex')}`;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function runner(d: RunnerDeps) {
  let active: Run | null = null;
  let last: Last | null = null;

  const check = (to: string): Refusal[] =>
    preflight({
      to,
      phone: d.phones.get(to),
      head: d.head(),
      built: d.built(),
      link: d.link,
      running: active?.spec.name ?? null,
    });

  const idle = async (to: string): Promise<number> => {
    Object.assign(d.link, CLEAR);
    return d.phones.send(to, { go: 'idle.html' }).catch(() => 0);
  };

  // Records a test-failed for every test of the round that hasn't ended, started or not. Returns the
  // error instead of throwing (the event log unwritable), so the link and phone are cleared regardless.
  const failRest = (r: Run, reason: string): unknown => {
    try {
      for (const test of r.running.keys()) d.events.record({ type: 'test-failed', test, reason });
      for (const q of r.queue.slice(r.slots.next))
        d.events.record({ type: 'test-failed', test: q.test, reason: `Not run: ${reason}` });
      return null;
    } catch (e) {
      return e;
    }
  };

  const interrupt = (r: Run, reason: string) => {
    for (const [test, { slot }] of r.running) {
      const q = r.queue.find((x) => x.test === test);
      const retry = newTest(r.queue.length + 1);
      if (q) r.queue.push({ ...q, test: retry });
      r.running.delete(test);
      r.slots = ended(r.slots, slot);
      r.outcomes.set(test, `interrupted: ${reason}`);
      d.events.record({ type: 'test-interrupted', test, reason, retry });
    }
    void d.phones.send(r.spec.to, { go: 'idle.html' }).catch(() => 0);
  };

  const listen = (r: Run) => (e: Stored) => {
    r.events.push(e);
    if ((e.type === 'test-done' || e.type === 'test-failed') && r.running.has(e.test)) {
      const slot = r.running.get(e.test)?.slot ?? 0;
      r.running.delete(e.test);
      r.slots = ended(r.slots, slot);
      r.outcomes.set(e.test, e.type === 'test-done' ? 'done' : `failed: ${e.reason}`);
      // With tests at once, unload it so its video stops fetching while the slot waits out the stagger.
      if (r.spec.concurrency > 1 && !r.aborted)
        void d.phones.send(r.spec.to, { go: 'idle.html', slot, of: r.spec.concurrency }).catch(() => 0);
    }
    r.poke();
  };

  async function startTest(r: Run, test: number, slot: number, now: number): Promise<void> {
    const q = r.queue[test];
    if (!q) return;
    r.slots = started(r.slots, slot, now);
    r.running.set(q.test, { slot, deadline: now + d.pageTimeoutMs });
    d.events.record({ type: 'test-start', test: q.test });
    const go = `${q.page}${q.page.includes('?') ? '&' : '?'}r=${q.test}`;
    const { concurrency: of, to } = r.spec;
    const sent = await d.phones.send(to, of > 1 ? { go, slot, of } : { go });
    if (sent === 0) interrupt(r, "The phone's remote lost its connection.");
  }

  const nap = (r: Run, ms: number) =>
    new Promise<void>((resolve) => {
      const timer = Number.isFinite(ms) ? setTimeout(resolve, Math.max(0, ms)) : undefined;
      r.poke = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  // Whether the phone can take a new test (connected, screen kept on). A phone whose screen went off or
  // whose remote disconnected interrupts the running tests; one not ready for wakeTimeoutMs fails the round.
  function phoneReady(r: Run, now: number): boolean {
    const p = d.phones.get(r.spec.to);
    const lost = !p?.connected ? 'remote lost its connection' : p.screen === 'hidden' ? 'screen went off' : null;
    if (lost && r.running.size) interrupt(r, `The phone's ${lost}.`);
    const ready = p?.connected === true && p.screen === 'awake';
    r.pausedAt = ready ? null : (r.pausedAt ?? now);
    if (r.pausedAt !== null && now - r.pausedAt >= d.wakeTimeoutMs)
      throw new Error(`The phone wasn't back, connected with its screen on, within ${d.wakeTimeoutMs / 1000} s.`);
    return ready;
  }

  const timeOut = (r: Run, now: number) => {
    for (const [test, t] of r.running)
      if (t.deadline <= now)
        d.events.record({ type: 'test-failed', test, reason: `No result within ${d.pageTimeoutMs / 1000} s.` });
  };

  // When the loop must look again, unless an event comes first.
  const nextLook = (r: Run, next: Decision) =>
    Math.min(
      next.kind === 'wait' ? next.until : Number.POSITIVE_INFINITY,
      ...[...r.running.values()].map((t) => t.deadline),
      r.pausedAt === null ? Number.POSITIVE_INFINITY : r.pausedAt + d.wakeTimeoutMs,
    );

  async function loop(r: Run): Promise<void> {
    const { concurrency, staggerMs } = r.spec;
    while (!r.aborted) {
      const now = Date.now();
      const ready = phoneReady(r, now);
      timeOut(r, now);
      const next = decide(r.slots, r.queue.length, { concurrency, staggerMs }, now);
      if (next.kind === 'done') return;
      if (next.kind === 'start' && ready) await startTest(r, next.test, next.slot, now);
      else await nap(r, nextLook(r, next) - now);
    }
  }

  // The round stops owning the lab: it hears no more events, and another round may start.
  const release = (r: Run) => {
    r.unsubscribe();
    if (active === r) active = null;
  };

  // The round's summary, where it was banked, and why its results weren't written (null when they were).
  const save = async (r: Run): Promise<{ summary: Summary[]; bank: string | null; why: string | null }> => {
    try {
      // A Run is a Finished round: its spec, events, whether aborted, commit and device.
      return { ...(await d.save(r)), why: null };
    } catch (e) {
      return { summary: [], bank: null, why: `Results not written: ${message(e)}` };
    }
  };

  // A round that ended by itself: its unfinished tests fail with its error, it lets go, the link clears.
  async function settle(r: Run, error: string | null): Promise<void> {
    const unrecorded = error ? failRest(r, error) : null;
    release(r);
    await idle(r.spec.to);
    if (unrecorded) throw unrecorded;
  }

  // However the round ended: clear the link, idle the phone, write the results. An aborted round was
  // released and idled by abort; idling again could unload the next round's first test.
  async function finish(r: Run, error: string | null): Promise<void> {
    if (!r.aborted) await settle(r, error);
    const saved = await save(r);
    const why = [error, saved.why].filter(Boolean).join(' ') || null;
    const outcome = r.aborted ? 'aborted' : why ? 'failed' : 'done';
    const { summary, bank } = saved;
    last = { id: r.id, name: r.spec.name, outcome, why: r.aborted ? 'Aborted.' : why, summary, bank };
  }

  async function run(r: Run): Promise<void> {
    let why: string | null = null;
    try {
      await loop(r);
    } catch (error) {
      why = message(error);
    }
    await finish(r, why);
  }

  return {
    // The running round's name, or null.
    running: () => active?.spec.name ?? null,

    // Starts a round unless a check refuses it; returns the round's id and its tests, or the refusals.
    start(spec: Spec): { ok: true; id: string; tests: string[] } | { ok: false; refusals: Refusal[] } {
      const refusals = check(spec.to);
      if (refusals.length) return { ok: false, refusals };
      const queue = spec.pages.map(({ page, label }, i) => ({ test: newTest(i + 1), page, label }));
      const r: Run = {
        id: randomBytes(4).toString('hex'),
        spec,
        queue,
        slots: slots(spec.concurrency),
        running: new Map(),
        events: [],
        pausedAt: null,
        aborted: false,
        poke: () => {},
        outcomes: new Map(),
        unsubscribe: () => {},
        commit: d.head(),
        device: d.phones.get(spec.to)?.ua === 'iPhone' ? 'iPhone' : 'other',
      };
      active = r;
      r.unsubscribe = d.events.subscribe(listen(r));
      // A copy: retries join the queue, not the plan as recorded.
      d.events.record({ type: 'plan', round: spec.name, label: spec.label, tests: [...queue] } satisfies LabEvent);
      if (spec.link === 'sim') Object.assign(d.link, SIM);
      // run catches the round's own errors; anything past that must not take the lab server down.
      run(r).catch((error: unknown) => console.error(`round ${spec.name}:`, error));
      return { ok: true, id: r.id, tests: queue.map((q) => q.test) };
    },

    status(to: string) {
      const r = active;
      return {
        round: r && {
          id: r.id,
          name: r.spec.name,
          label: r.spec.label,
          paused: r.pausedAt !== null,
          // The tests that count: an interrupted one is replaced by its retry.
          tests: r.queue.length - [...r.outcomes.values()].filter((o) => o.startsWith('interrupted')).length,
          running: [...r.running].map(([test, { slot }]) => ({
            test,
            slot,
            page: r.queue.find((q) => q.test === test)?.page ?? '',
          })),
          outcomes: Object.fromEntries(r.outcomes),
        },
        last,
        link: { ...d.link },
        phone: d.phones.get(r?.spec.to ?? to) ?? null,
        refusals: check(to),
      };
    },

    // Stops the running round, if any; in every case clears the link and idles the phone.
    async abort(to: string): Promise<{ aborted: string | null; idled: number }> {
      const r = active;
      let unrecorded: unknown = null;
      if (r) {
        r.aborted = true;
        unrecorded = failRest(r, 'Round aborted.');
        release(r);
        r.poke();
      }
      const idled = await idle(r?.spec.to ?? to);
      if (unrecorded) throw unrecorded;
      return { aborted: r?.spec.name ?? null, idled };
    },
  };
}

export type Runner = ReturnType<typeof runner>;
