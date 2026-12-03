// The link check at round.start: the phone's measured network against the round's declared link. The Mac is
// on 192.0.2.0/24 (server/lab-harness.ts probeWith); tailscale's answer is stubbed.
import { safe } from '@orpc/client';
import { afterEach, describe, expect, it } from 'vitest';
import { type Lab, probeWith, round, start, status, stopAll, until } from './lab-harness.ts';

afterEach(stopAll);

const LAN = '192.0.2.77:41641';
const ELSEWHERE = '198.51.100.9:41641';

async function why(l: Lab, extra: { sim?: boolean } = {}) {
  const [error] = await round(l, ['sws/index.html?fake=200'], extra);
  return (error as { data?: { refusals?: { check: string; why: string }[] } } | null)?.data?.refusals ?? [];
}
const cellular = (l: Lab) =>
  safe(l.ctl.round.start({ name: 'r1', pages: ['sws/index.html?fake=200'], staggerMs: 0, link: 'cellular' }));

describe('link check', () => {
  it('refuses --sim and --link wifi when the phone reaches the Mac over another network', async () => {
    const l = await start({ probe: probeWith(ELSEWHERE) });
    await l.phone();
    for (const extra of [{ sim: true }, {}]) {
      expect(await why(l, extra)).toEqual([
        { check: 'path', why: "The phone isn't on the Mac's Wi-Fi: it reaches the Mac over another network." },
      ]);
    }
  });

  it('refuses a relay-only phone the same way', async () => {
    const l = await start({ probe: probeWith('') });
    await l.phone();
    expect(await why(l, { sim: true })).toMatchObject([{ check: 'path' }]);
  });

  it("refuses --link cellular when the phone is on the Mac's Wi-Fi", async () => {
    const l = await start({ probe: probeWith(LAN) });
    await l.phone();
    const [error] = await cellular(l);
    expect(error).toMatchObject({
      data: {
        refusals: [{ check: 'path', why: "The phone is on the Mac's Wi-Fi; turn Wi-Fi off for a cellular round." }],
      },
    });
  });

  it('refuses when the phone is offline or not among the peers', async () => {
    for (const probe of [probeWith(LAN, { online: false }), probeWith(LAN, { host: 'nobody' })]) {
      const l = await start({ probe });
      await l.phone();
      expect(await why(l)).toMatchObject([{ check: 'path', why: expect.stringContaining("Can't tell") }]);
    }
  });

  it('starts a cellular round on another network, and records the path with a sim round on Wi-Fi', async () => {
    const away = await start({ probe: probeWith(ELSEWHERE) });
    await away.phone();
    expect((await cellular(away))[0]).toBeNull();

    const l = await start();
    await l.phone();
    const [error] = await round(l, ['sws/index.html?fake=200'], { sim: true });
    expect(error).toBeNull();
    await until(
      () => status(l),
      (s) => s.last !== null,
    );
  });

  it('asks tailscale only at round.start, never for status', async () => {
    let asked = 0;
    const probe = {
      ...probeWith(LAN),
      tailscale: () => {
        asked++;
        return probeWith(LAN).tailscale();
      },
    };
    const l = await start({ probe });
    await l.phone();
    await status(l);
    expect(asked).toBe(0);
  });
});
