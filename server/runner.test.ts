// The round runner's edges, end to end (server/lab-harness.ts): tests at once cut short by the phone,
// a round that can't write its results, and a round's link and pages left alone while it runs.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { safe } from '@orpc/client';
import { afterEach, describe, expect, it } from 'vitest';
import { round, start, status, stopAll, until } from './lab-harness.ts';

afterEach(stopAll);

describe('the runner', () => {
  it('with tests at once, a screen lock interrupts every running test and re-queues each', async () => {
    const l = await start();
    const f = await l.phone();
    const pages = ['sws/index.html?fake=1500', 'psvm/index.html?fake=1500', 'sws/index.html?exact=1&fake=1500'];
    await round(l, pages, { concurrency: 3 });
    await until(
      () => status(l),
      (s) => s.round?.running.length === 3,
    );
    await f.screen('hidden');
    const paused = await until(
      () => status(l),
      (s) => s.round?.paused === true,
    );
    expect(paused.round).toMatchObject({ tests: 3, running: [] });
    expect(Object.values(paused.round?.outcomes ?? {})).toEqual(
      Array(3).fill("interrupted: The phone's screen went off."),
    );
    await f.screen('awake');
    const s = await until(
      () => status(l),
      (s) => s.last !== null,
    );
    expect(s.last).toMatchObject({ outcome: 'done' });
    const r = l.results('r1').round;
    expect(r?.interrupted).toHaveLength(3);
    expect(r?.tests.map((t) => [t.page, t.status])).toEqual(pages.map((p) => [p, 'done']));
  });

  it("a round that can't write its results still ends: failed, saying why, link cleared", async () => {
    const l = await start();
    // www/data is a file, so the round's comparison data can't be written there.
    writeFileSync(join(l.www, 'data'), '');
    await l.phone();
    await round(l, ['sws/index.html?fake=200'], { sim: true });
    const s = await until(
      () => status(l),
      (s) => s.last !== null,
    );
    expect(s.last?.outcome).toBe('failed');
    expect(s.last?.why).toMatch(/^Results not written: /);
    expect(s.link).toEqual({ delayMs: 0, jitterMs: 0, slowPct: 0, bwKbps: 0 });
  });

  it("refuses to change the link or the phone's page while a round runs", async () => {
    const l = await start();
    await l.phone();
    await round(l, ['sws/index.html?fake=hang'], { sim: true });
    const calls: Promise<unknown>[] = [l.ctl.link.clear(), l.ctl.link.set({}), l.ctl.phone.go({ url: 'idle.html' })];
    for (const call of calls) {
      const [error] = await safe(call);
      expect(error?.message).toBe('Round r1 is running: abort it first (round.abort).');
    }
    expect(await l.ctl.link.get()).toMatchObject({ delayMs: 300 });
  });
});
