import { safe } from '@orpc/client';
import { afterEach, expect, it } from 'vitest';
import { OLD_SHELL, start, status, stopAll, until } from './lab-harness.ts';

afterEach(stopAll);

const remoteId = (i: number) => `desktop-0123456789ab-${i}`;
const desktop = [1, 2, 3, 4, 5].map(remoteId);
const pages = desktop.map(() => 'sws/index.html?fake=1500');

it('checks every desktop remote for connection, visibility and the built shell', async () => {
  const l = await start();
  await l.phone('hidden', { id: remoteId(1) });
  await l.phone('awake', { id: remoteId(2), shell: OLD_SHELL });
  const [error] = await safe(l.ctl.round.start({ name: 'desktop', pages, sim: true, desktop }));
  expect(error).toMatchObject({
    data: {
      refusals: [
        { check: 'awake', why: expect.stringContaining('Desktop remote 1') },
        { check: 'page', why: expect.stringContaining('Desktop remote 2') },
        ...[3, 4, 5].map((i) => ({ check: 'phone', why: expect.stringContaining(`Desktop remote ${i}`) })),
      ],
    },
  });
});

it('dispatches one test per remote on sim and tags every stored round event', async () => {
  const l = await start();
  const phone = await l.phone();
  const remotes = await Promise.all(desktop.map((id) => l.phone('awake', { id })));
  const run = await l.ctl.round.start({ name: 'desktop', pages, sim: true, desktop });
  const s = await until(
    () => status(l),
    (s) => s.round?.running.length === 5,
  );
  expect(s.link).toMatchObject({ delayMs: 300, jitterMs: 150, bwKbps: 15_000 });
  await phone.screen('hidden');
  const done = await until(
    () => status(l),
    (s) => s.last?.id === run.id,
  );
  expect(done.last?.outcome).toBe('done');
  expect(done.link).toEqual({ delayMs: 0, jitterMs: 0, slowPct: 0, bwKbps: 0 });
  expect(phone.messages).toEqual([]);
  for (const [i, remote] of remotes.entries()) {
    expect(remote.messages[0]).toEqual({ go: `${pages[i]}&r=${run.tests[i]}` });
    expect(remote.messages.at(-1)).toEqual({ go: 'idle.html' });
  }
  const { events } = l.results('desktop');
  expect(events.filter((e) => e.type === 'test-done')).toHaveLength(5);
  expect(new Set(events.map((e) => e.device))).toEqual(new Set(['desktop-webkit']));
  expect(events.find((e) => e.type === 'screen' && e.phone === 'phone')).toBeUndefined();
});
