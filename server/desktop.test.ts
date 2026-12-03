import { safe } from '@orpc/client';
import { afterEach, expect, it } from 'vitest';
import type { LabEvent } from '../ui/events.ts';
import { OLD_SHELL, probeWith, SRC, start, status, stopAll, until } from './lab-harness.ts';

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

it('skips the link check: desktop remotes have no network to measure', async () => {
  const l = await start({ probe: probeWith('198.51.100.9:41641') });
  const [error] = await safe(l.ctl.round.start({ name: 'desktop', pages, sim: true, desktop }));
  const checks = (error as { data?: { refusals?: { check: string }[] } } | null)?.data?.refusals?.map((r) => r.check);
  expect(checks).toContain('phone');
  expect(checks).not.toContain('path');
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

it('keeps a desktop test open when its final jump beacon arrives after done', async () => {
  const l = await start();
  const id = remoteId(1);
  await l.phone('awake', { id });
  const run = await l.ctl.round.start({
    name: 'late-jump',
    pages: ['sws/index.html?fake=hang'],
    sim: true,
    desktop: [id],
  });
  const test = run.tests[0];
  if (!test) throw new Error('Missing test id');
  const post = async (event: LabEvent) => {
    const r = await fetch(`${l.url}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event),
    });
    expect(r.status).toBe(204);
  };
  await post({ type: 'test-build', test, build: SRC });
  await post({ type: 'startup', test, arm: 'sws2', firstFrameMs: 100, duration: 100, jumps: [60], clock: 'presented' });
  await post({ type: 'test-done', test });
  expect((await status(l)).round?.running.map((t) => t.test)).toEqual([test]);
  await post({
    type: 'jump',
    test,
    arm: 'sws2',
    to: 60,
    ms: 200,
    advanceMs: 250,
    landed: 60,
    stalled: false,
    clock: 'presented',
    wasPaused: false,
    dropped: 0,
  });
  const done = await until(
    () => status(l),
    (s) => s.last?.id === run.id,
  );
  expect(done.last?.summary[0]).toMatchObject({ firstPicture: 100, typicalJump: 200, failed: 0 });
});
