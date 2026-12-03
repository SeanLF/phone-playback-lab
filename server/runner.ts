// Schedules tests on one phone or several desktop remotes. A stale page fails at once. Lost phone
// tests are re-queued until the phone is back. Every ending clears the link and idles the remotes.
import { randomBytes } from 'node:crypto';
import { type LabEvent, MAX_DESKTOP_REMOTES, type Stored } from '../ui/events.ts';
import type { Summary } from '../ui/results-data.ts';
import { stalePage } from './build-stamp.ts';
import type { Link } from './files.ts';
import { desktopReady, lostWhy, measurePath, type Refusal, roundPreflight, updateApps, withPath } from './preflight.ts';
import type { Last, Run, RunnerDeps, Spec } from './runner-types.ts';
import { type Decision, decide, ended, slots, started } from './schedule.ts';

// The simulated bad link: 300–450 ms per request, 15 Mbit/s per response.
export const SIM: Link = { delayMs: 300, jitterMs: 150, slowPct: 0, bwKbps: 15_000 };
const CLEAR: Link = { delayMs: 0, jitterMs: 0, slowPct: 0, bwKbps: 0 };
const newTest = (n: number) => `t${n}-${randomBytes(3).toString('hex')}`;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const targets = (s: Spec) => s.desktop ?? [s.to];

function missingResults(r: Run, test: string): boolean {
  const mine = r.events.filter((e) => 'test' in e && e.test === test);
  const startup = mine.find((e) => e.type === 'startup');
  return !startup || mine.filter((e) => e.type === 'jump').length < startup.jumps.length;
}

export function runner(d: RunnerDeps) {
  let active: Run | null = null;
  let last: Last | null = null;

  const idle = async (remotes: string[]): Promise<number> => {
    Object.assign(d.link, CLEAR);
    const sent = await Promise.all(remotes.map((to) => d.phones.send(to, { go: 'idle.html' }).catch(() => 0)));
    return sent.reduce((sum, n) => sum + n, 0);
  };

  const sendSlot = ({ spec }: Run, go: string, slot: number) => {
    const to = spec.desktop?.[slot] ?? spec.to;
    return d.phones.send(to, spec.desktop || spec.concurrency === 1 ? { go } : { go, slot, of: spec.concurrency });
  };

  const eventDevice = (event: LabEvent) => {
    const r = active;
    if (!r?.spec.desktop) return;
    if ('phone' in event && !r.spec.desktop.includes(event.phone)) return;
    if ('test' in event && event.test && !r.queue.some((q) => q.test === event.test)) return;
    return r.device;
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

  // A running test ended: its slot frees; with tests at once, it is unloaded so its video stops fetching
  // while the slot waits out the stagger.
  const end = (r: Run, test: string, outcome: string) => {
    const slot = r.running.get(test)?.slot ?? 0;
    r.running.delete(test);
    r.slots = ended(r.slots, slot);
    r.outcomes.set(test, outcome);
    if (r.spec.concurrency > 1 && !r.aborted) void sendSlot(r, 'idle.html', slot).catch(() => 0);
  };

  const listen = (r: Run) => (e: Stored) => {
    r.events.push(e);
    const stale = stalePage(r.build, r.events, e);
    if (stale && r.running.has(stale.test))
      d.events.record({ type: 'test-failed', test: stale.test, reason: stale.why });
    if (e.type === 'test-failed' && r.running.has(e.test)) end(r, e.test, `failed: ${e.reason}`);
    if (e.type === 'test-done' || e.type === 'jump' || e.type === 'startup') settleTest(r, e);
    r.poke();
  };

  function settleTest(r: Run, e: Extract<Stored, { type: 'test-done' | 'jump' | 'startup' }>) {
    const t = r.running.get(e.test);
    if (!t) return;
    if (e.type === 'test-done') {
      t.reportedDone = true;
      // At most one second for result beacons that reached the server after test-done.
      t.deadline = Math.min(t.deadline, Date.now() + 1000);
    }
    if (t.reportedDone && (!r.spec.desktop || !missingResults(r, e.test))) end(r, e.test, 'done');
  }

  async function startTest(r: Run, test: number, slot: number, now: number): Promise<void> {
    const q = r.queue[test];
    if (!q) return;
    r.slots = started(r.slots, slot, now);
    r.running.set(q.test, { slot, deadline: now + d.pageTimeoutMs });
    d.events.record({ type: 'test-start', test: q.test });
    const go = `${q.page}${q.page.includes('?') ? '&' : '?'}r=${q.test}`;
    const sent = await sendSlot(r, go, slot);
    if (sent === 0 && r.spec.desktop) throw new Error(`Desktop remote ${slot + 1} disconnected.`);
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

  // Whether the phone can take a new test (connected, screen kept on). A phone whose screen went off, whose
  // remote disconnected or stopped answering interrupts the running tests; one not ready for wakeTimeoutMs
  // fails the round.
  function phoneReady(r: Run, now: number): boolean {
    const p = d.phones.get(r.spec.to);
    if (r.running.size) {
      const lost = lostWhy(p);
      if (lost) interrupt(r, lost);
    }
    const ready = p?.connected === true && p.screen === 'awake';
    r.pausedAt = ready ? null : (r.pausedAt ?? now);
    if (r.pausedAt !== null && now - r.pausedAt >= d.wakeTimeoutMs)
      throw new Error(`The phone wasn't back, connected with its screen on, within ${d.wakeTimeoutMs / 1000} s.`);
    return ready;
  }

  const timeOut = (r: Run, now: number) => {
    for (const [test, t] of r.running) {
      if (t.deadline > now) continue;
      if (t.reportedDone) end(r, test, 'done');
      else d.events.record({ type: 'test-failed', test, reason: `No result within ${d.pageTimeoutMs / 1000} s.` });
    }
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
      const ready = r.spec.desktop ? desktopReady(d.phones, r.spec.desktop) : phoneReady(r, now);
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
    await idle(targets(r.spec));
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
    eventDevice,

    // Starts a round unless a check refuses it (a stale app is pushed first, but not during a round: no swap then).
    async start(spec: Spec): Promise<{ ok: true; id: string; tests: string[] } | { ok: false; refusals: Refusal[] }> {
      if (!active) await updateApps(d, targets(spec));
      const measured = await measurePath(d, spec);
      const refusals = roundPreflight(d, targets(spec), active?.spec.name ?? null, true, !!spec.desktop, measured);
      if (refusals.length) return { ok: false, refusals };
      const queue = spec.pages.map(({ page, label }, i) => ({ test: newTest(i + 1), page, label }));
      const r: Run = {
        id: randomBytes(4).toString('hex'),
        spec: withPath(spec, measured),
        queue,
        slots: slots(spec.concurrency, spec.desktop ? MAX_DESKTOP_REMOTES : undefined),
        running: new Map(),
        events: [],
        pausedAt: null,
        aborted: false,
        poke: () => {},
        outcomes: new Map(),
        unsubscribe: () => {},
        build: d.built()?.build ?? '',
        commit: d.head(),
        device: spec.desktop ? 'desktop-webkit' : d.phones.get(spec.to)?.ua === 'iPhone' ? 'iPhone' : 'other',
      };
      active = r;
      const receive = listen(r);
      r.unsubscribe = d.events.subscribe((e) => {
        if (!spec.desktop || e.device === r.device) receive(e);
      });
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
        phone: d.phones.get(r?.spec.desktop?.[0] ?? r?.spec.to ?? to) ?? null,
        refusals: roundPreflight(d, r ? targets(r.spec) : [to], r?.spec.name ?? null, false, !!r?.spec.desktop),
      };
    },

    // Stops the running round, if any; in every case clears the link and idles the phone.
    async abort(to: string, id?: string): Promise<{ aborted: string | null; idled: number }> {
      const r = active;
      if (id && r?.id !== id) return { aborted: null, idled: 0 };
      let unrecorded: unknown = null;
      if (r) {
        r.aborted = true;
        unrecorded = failRest(r, 'Round aborted.');
        release(r);
        r.poke();
      }
      const idled = await idle(r ? targets(r.spec) : [to]);
      if (unrecorded) throw unrecorded;
      return { aborted: r?.spec.name ?? null, idled };
    },
  };
}

export type Runner = ReturnType<typeof runner>;
