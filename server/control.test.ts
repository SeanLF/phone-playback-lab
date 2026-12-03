// The control plane end to end: a lab server on a real socket, the fake remote on its control stream,
// the typed client the tools use (server/lab-harness.ts). Each preflight check has a case where only it fails.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { safe } from '@orpc/client';
import { afterEach, describe, expect, it } from 'vitest';
import { APP, type Lab, OLD_SHELL, OLD_SRC, round, SHELL, start, status, stopAll, until } from './lab-harness.ts';

afterEach(stopAll);

// What a refused round names as failing.
async function refused(l: Lab): Promise<string[]> {
  const [error] = await round(l, ['sws/index.html?fake=1000']);
  return (error as { data?: { refusals?: { check: string }[] } } | null)?.data?.refusals?.map((r) => r.check) ?? [];
}

describe('preflight', () => {
  it('starts a round when every check passes', async () => {
    const l = await start();
    await l.phone();
    const [error, ok] = await round(l, ['sws/index.html?fake=200']);
    expect(error).toBeNull();
    expect(ok?.tests).toHaveLength(1);
    const s = await until(
      () => status(l),
      (s) => s.last !== null,
    );
    expect(s.last).toMatchObject({ outcome: 'done' });
  });

  it('refuses when no phone is connected', async () => {
    expect(await refused(await start())).toEqual(['phone']);
  });

  it("refuses when the phone's screen is off or may lock", async () => {
    const l = await start();
    const f = await l.phone('unguarded');
    expect(await refused(l)).toEqual(['awake']);
    await f.screen('hidden');
    expect(await refused(l)).toEqual(['awake']);
  });

  it("refuses when the pages in www/ are not built from the tree's page sources", async () => {
    const l = await start({ stamp: { build: OLD_SRC, shell: SHELL, app: APP } });
    await l.phone();
    expect(await refused(l)).toEqual(['build']);
  });

  it('refuses when www/ has no build stamp', async () => {
    const l = await start({ stamp: null });
    await l.phone('awake', { shell: SHELL, app: APP });
    expect(await refused(l)).toEqual(['build']);
  });

  it('refuses at round.start when the page sources have uncommitted changes, asking git only then', async () => {
    let asked = 0;
    const l = await start({ uncommitted: () => ++asked > 0 });
    await l.phone();
    expect((await status(l)).refusals).toEqual([]);
    expect(asked).toBe(0);
    const [error] = await round(l, ['sws/index.html?fake=1000']);
    expect(error).toMatchObject({
      data: { refusals: [{ check: 'source', why: 'Page sources have uncommitted changes: commit them first.' }] },
    });
    expect(asked).toBe(1);
  });

  it("refuses when the phone's remote is not the one in www/", async () => {
    const l = await start();
    await l.phone('awake', { shell: OLD_SHELL });
    expect(await refused(l)).toEqual(['page']);
  });

  it('refuses a round name the lab writes itself', async () => {
    const l = await start();
    await l.phone();
    for (const name of ['events', 'latest', 'Events', 'LATEST']) {
      const [error] = await safe(l.ctl.round.start({ name, pages: ['sws/index.html?fake=200'] }));
      expect(error).not.toBeNull();
    }
  });
  it("refuses to reuse a finished round's name, so its results stay", async () => {
    const l = await start();
    await l.phone();
    await round(l, ['sws/index.html?fake=200']);
    await until(
      () => status(l),
      (s) => s.last !== null,
    );
    expect(await refused(l)).toEqual(['name']);
  });
  it('refuses while the bad link is on', async () => {
    const l = await start();
    await l.phone();
    await l.ctl.link.set({ delayMs: 300 });
    expect(await refused(l)).toEqual(['link']);
  });

  it('refuses while another round runs', async () => {
    const l = await start();
    await l.phone();
    expect((await round(l, ['sws/index.html?fake=hang']))[0]).toBeNull();
    expect(await refused(l)).toEqual(['round']);
  });
});

describe('screen lock mid-round', () => {
  it('marks the running test interrupted, re-queues it, and runs it once the screen is back on', async () => {
    const l = await start();
    const f = await l.phone();
    const [, ok] = await round(l, ['sws/index.html?fake=1500', 'psvm/index.html?fake=300']);
    const first = ok?.tests[0];
    await until(
      () => status(l),
      (s) => s.round?.running[0]?.test === first,
    );
    await f.screen('hidden');
    const paused = await until(
      () => status(l),
      (s) => s.round?.paused === true,
    );
    expect(paused.round).toMatchObject({ tests: 2, running: [] });
    expect(f.messages.at(-1)).toEqual({ go: 'idle.html' });
    await f.screen('awake');
    const s = await until(
      () => status(l),
      (s) => s.last !== null,
    );
    expect(s.last).toMatchObject({ outcome: 'done' });
    const { events, round: r } = l.results('r1');
    const cut = events.find((e) => e.type === 'test-interrupted');
    expect(cut).toMatchObject({ test: first, reason: "The phone's screen went off." });
    expect(r?.interrupted.map((t) => t.test)).toEqual([first]);
    expect(r?.tests.map((t) => [t.page, t.status])).toEqual([
      ['psvm/index.html?fake=300', 'done'],
      ['sws/index.html?fake=1500', 'done'],
    ]);
  });

  it('does the same when the remote loses its connection, and resumes when it reconnects', async () => {
    const l = await start();
    const f = await l.phone();
    const [, ok] = await round(l, ['sws/index.html?fake=1500']);
    await until(
      () => status(l),
      (s) => s.round?.running.length === 1,
    );
    f.close();
    await until(
      () => status(l),
      (s) => s.round?.paused === true,
    );
    await l.phone();
    const s = await until(
      () => status(l),
      (s) => s.last !== null,
    );
    expect(s.last).toMatchObject({ outcome: 'done' });
    const { round: r } = l.results('r1');
    expect(r?.interrupted.map((t) => t.test)).toEqual(ok?.tests);
    expect(r?.tests.map((t) => t.status)).toEqual(['done']);
  });
});

describe('abort and failure', () => {
  it('a round that fails (the phone never comes back) still clears the link and idles the phone', async () => {
    const l = await start({ wakeTimeoutMs: 300 });
    const f = await l.phone();
    await round(l, ['sws/index.html?fake=5000'], { sim: true });
    await until(
      () => status(l),
      (s) => s.round?.running.length === 1,
    );
    expect(await l.ctl.link.get()).toMatchObject({ delayMs: 300, bwKbps: 15_000 });
    await f.screen('hidden');
    const s = await until(
      () => status(l),
      (s) => s.last !== null,
    );
    expect(s.last).toMatchObject({ outcome: 'failed' });
    expect(s.link).toEqual({ delayMs: 0, jitterMs: 0, slowPct: 0, bwKbps: 0 });
    expect(f.messages.at(-1)).toEqual({ go: 'idle.html' });
  });

  it('abort clears the link and idles the phone at once, even while the round is stuck waiting', async () => {
    const l = await start();
    const f = await l.phone();
    await round(l, ['sws/index.html?fake=hang', 'sws/index.html?fake=hang'], { sim: true });
    await until(
      () => status(l),
      (s) => s.round?.running.length === 1,
    );
    await f.screen('unguarded');
    const r = await l.ctl.round.abort({});
    expect(r.aborted).toBe('r1');
    expect(await l.ctl.link.get()).toEqual({ delayMs: 0, jitterMs: 0, slowPct: 0, bwKbps: 0 });
    expect(f.messages.at(-1)).toEqual({ go: 'idle.html' });
    const s = await until(
      () => status(l),
      (s) => s.last !== null,
    );
    expect(s).toMatchObject({ round: null, last: { outcome: 'aborted' } });
    expect(l.results('r1').round?.tests.map((t) => t.status)).toEqual(['failed', 'failed']);
  });

  it('abort clears the link and idles the phone even when the event log can no longer be written', async () => {
    const runs = mkdtempSync(join(tmpdir(), 'lab-runs-'));
    const l = await start({ runs });
    const f = await l.phone();
    await round(l, ['sws/index.html?fake=hang'], { sim: true });
    await until(
      () => status(l),
      (s) => s.round?.running.length === 1,
    );
    rmSync(runs, { recursive: true });
    await safe(l.ctl.round.abort({}));
    expect(await l.ctl.link.get()).toEqual({ delayMs: 0, jitterMs: 0, slowPct: 0, bwKbps: 0 });
    expect(f.messages.at(-1)).toEqual({ go: 'idle.html' });
    expect((await status(l)).round).toBeNull();
  });

  it('abort with no round running still clears the link and idles the phone', async () => {
    const l = await start();
    const f = await l.phone();
    await l.ctl.link.set({ delayMs: 300 });
    expect(await l.ctl.round.abort({})).toEqual({ aborted: null, idled: 1 });
    expect(await l.ctl.link.get()).toMatchObject({ delayMs: 0 });
    await until(
      async () => f.messages.at(-1),
      (m) => m?.go === 'idle.html',
    );
  });
});

describe('link and phone', () => {
  it('sets the link; keys left out go back to 0; a rejected value changes nothing', async () => {
    const l = await start();
    await l.ctl.link.set({ delayMs: 9, jitterMs: 9, slowPct: 9, bwKbps: 9 });
    expect(await l.ctl.link.set({ delayMs: 300, bwKbps: 15000 })).toEqual({
      delayMs: 300,
      jitterMs: 0,
      slowPct: 0,
      bwKbps: 15000,
    });
    for (const bad of [{ delayMs: 300, slowPct: 500 }, { bwKbps: Number.POSITIVE_INFINITY }, { delayMs: -1 }]) {
      expect((await safe(l.ctl.link.set(bad)))[0]).not.toBeNull();
      expect(l.link).toEqual({ delayMs: 300, jitterMs: 0, slowPct: 0, bwKbps: 15000 });
    }
  });

  it('loads a page into a slot, reloads the remote, and reports the phone', async () => {
    const l = await start();
    const f = await l.phone();
    expect(await l.ctl.phone.go({ url: 'idle.html', slot: 1, of: 2 })).toEqual({ sent: 1 });
    expect((await safe(l.ctl.phone.go({ url: 'https://elsewhere/' })))[0]).not.toBeNull();
    expect((await safe(l.ctl.phone.go({ url: 'idle.html', slot: 2, of: 2 })))[0]).not.toBeNull();
    expect(await l.ctl.phone.reload({})).toEqual({ sent: 1 });
    await until(
      async () => f.messages.length,
      (n) => n === 2,
    );
    expect(f.messages).toEqual([{ go: 'idle.html', slot: 1, of: 2 }, { go: 'reload-remote' }]);
    expect(await l.ctl.phone.status()).toMatchObject([{ id: 'phone', connected: true, screen: 'awake', shell: SHELL }]);
  });

  it('refuses any request a browser makes to the router', async () => {
    const l = await start();
    const res = await fetch(`${l.url}/ctl/rpc/link/clear`, {
      method: 'POST',
      headers: { 'sec-fetch-site': 'same-origin' },
    });
    expect(res.status).toBe(403);
  });
});
