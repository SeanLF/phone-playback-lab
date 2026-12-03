// The remote's app is swapped in place (ui/remote-loader.ts), so a new one needs no reload and no tap. The
// server announces www/build.json's app hash on the control stream, and preflight pushes a stale app and
// waits for the phone to report the new one. On the fake remote (tools/fake-remote.ts), which swaps as the
// loader does when it hears of an app.
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeStamp } from './build-stamp.ts';
import { APP, type Lab, OLD_APP, round, SHELL, SRC, start, status, stopAll, until } from './lab-harness.ts';

afterEach(stopAll);

const NEW_APP = '3'.repeat(64);
const rebuilt = (l: Lab, app: string) => writeStamp(join(l.www), { build: SRC, shell: SHELL, app });
const phone = (l: Lab) => l.ctl.phone.status().then(([p]) => p);

describe('announcing the app', () => {
  it('tells a phone on an older app when it connects, and the phone reports both hashes', async () => {
    const l = await start();
    const f = await l.phone('awake', { app: OLD_APP });
    await until(
      () => phone(l),
      (p) => p?.app === APP,
    );
    expect(f.swaps).toEqual([APP]);
    expect(await phone(l)).toMatchObject({ shell: SHELL, app: APP });
  });

  it('tells nothing to a phone already on the app', async () => {
    const l = await start({ pingMs: 50 });
    const f = await l.phone();
    await new Promise((r) => setTimeout(r, 300));
    expect(f.swaps).toEqual([]);
  });

  it('announces a new build once, however many pings follow, and not as a reload', async () => {
    const l = await start({ pingMs: 50 });
    const f = await l.phone();
    rebuilt(l, NEW_APP);
    await until(
      () => phone(l),
      (p) => p?.app === NEW_APP,
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(f.swaps).toEqual([NEW_APP]);
    expect(f.messages.filter((m) => m.go === 'reload-remote')).toEqual([]);
  });
});

describe('a round with a stale app', () => {
  it('pushes the update and runs once the phone reports the new app', async () => {
    // Pings too far apart to do it: the push comes from round.start.
    const l = await start({ pingMs: 60_000, silentMs: 120_000 });
    const f = await l.phone();
    rebuilt(l, NEW_APP);
    expect(f.swaps).toEqual([]);
    expect((await status(l)).refusals.map((r) => r.check)).toEqual(['app']);
    const [error] = await round(l, ['sws/index.html?fake=200']);
    expect(error).toBeNull();
    expect(f.swaps).toEqual([NEW_APP]);
    await until(
      () => status(l),
      (s) => s.last?.name === 'r1',
    );
    expect(l.results('r1').round?.tests.map((t) => t.status)).toEqual(['done']);
  });

  it("refuses when the phone's remote doesn't update", async () => {
    const l = await start({ pingMs: 60_000, silentMs: 120_000, appWaitMs: 300 });
    const f = await l.phone('awake', { update: false });
    rebuilt(l, NEW_APP);
    const [error] = await round(l, ['sws/index.html?fake=200']);
    expect(error).toMatchObject({ data: { refusals: [{ check: 'app' }] } });
    expect((error as { message: string }).message).toContain("The phone's remote didn't update");
    expect(f.swaps).toEqual([]);
  });

  it('leaves a remote whose loader is out of date to the reload, not the app check', async () => {
    const l = await start({ pingMs: 60_000, silentMs: 120_000, appWaitMs: 300 });
    await l.phone('awake', { shell: 'f'.repeat(64), update: false });
    const [error] = await round(l, ['sws/index.html?fake=200']);
    expect(error).toMatchObject({ data: { refusals: [{ check: 'page' }] } });
  });
});

describe('during a round', () => {
  const running = (l: Lab) =>
    until(
      () => status(l),
      (s) => s.round !== null,
    );

  it('announces a new build only after the round ends', async () => {
    const l = await start({ pingMs: 50 });
    const f = await l.phone();
    await l.ctl.round.start({ name: 'r1', pages: ['sws/index.html?fake=1500'], link: 'wifi' });
    await running(l);
    rebuilt(l, NEW_APP);
    await new Promise((r) => setTimeout(r, 400));
    expect(f.swaps).toEqual([]);
    await until(
      () => status(l),
      (s) => s.last?.name === 'r1',
    );
    await until(
      async () => f.swaps,
      (swaps) => swaps.length === 1,
    );
    expect(f.swaps).toEqual([NEW_APP]);
    expect(l.results('r1').round?.tests.map((t) => t.status)).toEqual(['done']);
  });

  it('pushes nothing for a second round.start that is refused for the running one', async () => {
    const l = await start({ pingMs: 60_000, silentMs: 120_000 });
    const f = await l.phone();
    await l.ctl.round.start({ name: 'r1', pages: ['sws/index.html?fake=1500'], link: 'wifi' });
    await running(l);
    rebuilt(l, NEW_APP);
    const [error] = await round(l, ['sws/index.html?fake=200']);
    expect(error).toMatchObject({
      data: { refusals: expect.arrayContaining([{ check: 'round', why: expect.any(String) }]) },
    });
    expect(f.swaps).toEqual([]);
  });
});
