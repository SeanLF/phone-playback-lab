// A phone whose network vanishes without closing its stream (#37: round base3, its Tailscale tunnel
// suspended): the Mac pings, hears nothing, and stops calling it connected. The fake remote keeps its
// stream open and goes silent; the lab pings every 100 ms and gives up after 500 ms.
import { once } from 'node:events';
import { connect } from 'node:net';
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

  it('times out a page on the reconnected phone with its old stream still unread', async () => {
    const l = await start({ ...quick, pageTimeoutMs: 250 });
    const old = await l.unreadPhone();
    const [phone] = await until(
      () => l.ctl.phone.status(),
      ([p]) => p?.connected === false,
    );
    expect(phone?.quietMs).toBeGreaterThanOrEqual(quick.silentMs);

    const live = await l.phone();
    const [error, ok] = await round(l, ['sws/index.html?fake=hang']);
    expect(error).toBeNull();
    const test = ok?.tests[0];
    await until(
      async () => live.messages,
      (messages) => messages.some(({ go }) => go === `sws/index.html?fake=hang&r=${test}`),
    );
    await until(
      () => status(l),
      (s) => s.last !== null,
      1000,
    );
    expect(l.results('r1').events).toContainEqual(
      expect.objectContaining({ type: 'test-failed', test, reason: 'No result within 0.25 s.' }),
    );
    expect(new TextDecoder().decode((await old.read()).value)).toBe(': open\n\n');
    expect((await old.read()).done).toBe(true);
  });

  it('retires a blocked stream and reports zero deliveries when it is the only stream', async () => {
    const l = await start(quick);
    await l.unreadPhone();
    expect(await l.ctl.phone.reload({})).toEqual({ sent: 0 });
    expect(await l.ctl.phone.status()).toMatchObject([{ id: 'phone', connected: false, quietMs: null }]);
  });

  it('reports delivery as soon as one stream for the phone takes the message', async () => {
    const l = await start({ ...quick, pingMs: 60_000, silentMs: 60_000 });
    const old = await l.unreadPhone();
    const live = await l.phone();
    expect(await l.ctl.phone.reload({})).toEqual({ sent: 1 });
    // The stream's first line, the app announcement and the screen.
    await old.read();
    await old.read();
    await old.read();
    // The write was still pending on the unread stream when the reload call returned.
    expect(new TextDecoder().decode((await old.read()).value)).toContain('reload-remote');
    await until(
      async () => live.messages,
      (messages) => messages.some(({ go }) => go === 'reload-remote'),
    );
  });

  it('closes the socket of a stream whose write stays blocked, so the phone reconnects', async () => {
    const l = await start({ ...quick, pingMs: 60_000, silentMs: 60_000 });
    const { port } = new URL(l.url);
    // A peer that reads, but far too slowly: one chunk every 200 ms, so its buffers fill and stay full.
    const peer = connect({ host: '127.0.0.1', port: Number(port) });
    peer.on('error', () => {});
    peer.write('GET /ctl/events?id=phone HTTP/1.1\r\nhost: x\r\naccept: text/event-stream\r\n\r\n');
    peer.on('data', () => {
      peer.pause();
      setTimeout(() => peer.resume(), 200);
    });
    await once(peer, 'connect');
    try {
      await until(
        () => l.ctl.phone.status(),
        ([p]) => p?.connected === true,
      );
      // Fill the socket buffers until a write stalls: that call returns after the 2 s write timeout.
      let stalledAt = 0;
      const go = async () => {
        const t = Date.now();
        await l.ctl.phone.go({ url: `sws/index.html?pad=${'x'.repeat(400)}` });
        if (Date.now() - t > 1000) stalledAt ||= t;
      };
      for (let i = 0; i < 20_000 && !stalledAt; i++) await Promise.all(Array.from({ length: 20 }, go));
      expect(stalledAt).toBeGreaterThan(0);
      // The write timed out at 2 s; the server's socket must close right behind it. (The peer itself sees the
      // reset only as it drains its backlog, at its own pace.)
      const mine = l.sockets.get(peer.localPort ?? 0);
      if (!mine) throw new Error('the server never saw the peer');
      if (!mine.destroyed) await once(mine, 'close');
      expect(Date.now() - stalledAt).toBeLessThan(2500);
    } finally {
      peer.destroy();
    }
    // The phone's EventSource reconnects.
    await l.phone();
    expect(await l.ctl.phone.status()).toMatchObject([{ id: 'phone', connected: true }]);
  }, 30_000);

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
