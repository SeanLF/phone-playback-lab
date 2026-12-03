// A phone whose network vanishes without closing its stream (#37: round base3, its Tailscale tunnel
// suspended): the Mac pings, hears nothing, and stops calling it connected. The fake remote keeps its
// stream open and goes silent; the lab pings every 100 ms and gives up after 500 ms.
import { afterEach, describe, expect, it } from 'vitest';
import { OLD_SHELL, round, start, status, stopAll, until } from './lab-harness.ts';

afterEach(stopAll);

const quick = { pingMs: 100, silentMs: 500 };

describe('a phone that goes silent', () => {
  it('is not connected once it stops answering, and a round is refused', async () => {
    const l = await start(quick);
    const f = await l.phone();
    expect(await l.ctl.phone.status()).toMatchObject([{ id: 'phone', connected: true }]);
    f.silent(true);
    const [phone] = await until(
      () => l.ctl.phone.status(),
      ([p]) => p?.connected === false,
      3000,
    );
    expect(phone?.quietMs).toBeGreaterThanOrEqual(quick.silentMs);
    const [error] = await round(l, ['sws/index.html?fake=200']);
    expect(error).toMatchObject({ data: { refusals: [{ check: 'phone' }] } });
    expect((error as { message: string }).message).toMatch(/^The phone hasn't answered for \d+ s: /);
    f.silent(false);
    await until(
      () => l.ctl.phone.status(),
      ([p]) => p?.connected === true,
    );
  });

  it('with a remote from before the pings, says to reload it rather than to check its network', async () => {
    const l = await start(quick);
    // An old remote: another shell than www/'s, and it never answers a ping.
    const f = await l.phone('awake', { shell: OLD_SHELL });
    f.silent(true);
    await until(
      () => l.ctl.phone.status(),
      ([p]) => p?.connected === false,
      3000,
    );
    const [error] = await round(l, ['sws/index.html?fake=200']);
    expect(error).toMatchObject({ data: { refusals: [{ check: 'phone' }] } });
    expect((error as { message: string }).message).toMatch(
      /^The phone hasn't answered for \d+ s, and its remote is out of date: reload it \(phone\.reload\)\.$/,
    );
  });

  it('mid-round, cuts its test short at once, pauses the round, and re-runs the test once it answers', async () => {
    // A page timeout far past the test's own timeout: the round must not wait it out.
    const l = await start({ ...quick, pageTimeoutMs: 60_000 });
    const f = await l.phone();
    const [, ok] = await round(l, ['sws/index.html?fake=1500']);
    const first = ok?.tests[0] ?? '';
    await until(
      () => status(l),
      (s) => s.round?.running[0]?.test === first,
    );
    f.silent(true);
    const paused = await until(
      () => status(l),
      (s) => s.round?.paused === true,
      3000,
    );
    expect(paused.round?.running).toEqual([]);
    expect(paused.round?.outcomes[first]).toMatch(/^interrupted: Lost the phone: no reply for \d+ s\.$/);
    f.silent(false);
    const s = await until(
      () => status(l),
      (s) => s.last !== null,
    );
    expect(s.last).toMatchObject({ outcome: 'done' });
    const r = l.results('r1').round;
    expect(r?.interrupted).toHaveLength(1);
    expect(r?.tests.map((t) => t.status)).toEqual(['done']);
  });
});
