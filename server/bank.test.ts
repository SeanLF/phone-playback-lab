// The results bank: a round on the fake remote banks itself; what may and may not be banked; pooling.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { safe } from '@orpc/client';
import fc from 'fast-check';
import * as v from 'valibot';
import { afterEach, describe, expect, it } from 'vitest';
import type { LabEvent, Stored } from '../ui/events.ts';
import { readStored } from '../ui/events.ts';
import { type Bank, type BankRound, type LinkKind, Meta } from '../ui/results-data.ts';
import { DEFAULT_SRC } from '../ui/test-media.ts';
import { bankRound } from './bank.ts';
import { type Derived, findings, pools } from './bank-pages.ts';
import { HEAD, round, start, status, stopAll, until } from './lab-harness.ts';

afterEach(stopAll);

const BYTES = 'not really a film';
const SHA = createHash('sha256').update(BYTES).digest('hex');

// A lab whose repo lists the default file in media/manifest.json, and whose www/ serves it.
async function labWithMedia(manifestSha = SHA) {
  const l = await start();
  mkdirSync(join(l.dir, 'media'), { recursive: true });
  writeFileSync(
    join(l.dir, 'media', 'manifest.json'),
    JSON.stringify({ files: [{ file: DEFAULT_SRC, sha256: manifestSha }] }),
  );
  mkdirSync(join(l.dir, 'www', 'media'), { recursive: true });
  writeFileSync(join(l.dir, 'www', DEFAULT_SRC), BYTES);
  return l;
}

const finished = async (l: Awaited<ReturnType<typeof start>>) =>
  (
    await until(
      () => status(l),
      (s) => s.last !== null,
    )
  ).last;

describe('a round on the fake remote', () => {
  it('banks itself: events.jsonl.gz and a meta.json the schema accepts, then the page data', async () => {
    const l = await labWithMedia();
    await l.phone();
    await round(l, ['sws/index.html?fake=300'], { sim: true });
    const last = await finished(l);
    expect(last).toMatchObject({ outcome: 'done', bank: expect.stringMatching(/^results\/\d{4}-\d\d-\d\d-r1$/) });
    const dir = join(l.dir, last?.bank ?? '');
    const meta = v.parse(Meta, JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')));
    expect(meta).toMatchObject({
      round: 'r1',
      link: 'sim',
      sim: { delayMs: 300, jitterMs: 150, slowPct: 0, bwKbps: 15_000 },
      // The harness's phone is on the Mac's Wi-Fi (server/lab-harness.ts).
      path: 'wifi',
      commit: HEAD,
      // The fake remote is no iPhone.
      device: 'other',
      media: [{ file: DEFAULT_SRC, sha256: SHA, matchesManifest: true }],
      variants: [{ page: 'sws/index.html?fake=300', arm: 'sws2-chain' }],
    });
    const events = readStored(gunzipSync(readFileSync(join(dir, 'events.jsonl.gz'))).toString('utf8'));
    expect(events.map((e) => e.type)).toContain('test-done');
    const bank = JSON.parse(readFileSync(join(l.dir, 'www', 'results', 'bank.json'), 'utf8')) as Bank;
    expect(bank.rounds.map((r) => `results/${r.id}`)).toEqual([last?.bank]);
    expect(existsSync(join(l.dir, 'www', 'data', `${bank.rounds[0]?.id}.json`))).toBe(true);
  });

  it('records the bytes it played, even when media/manifest.json lists another encode', async () => {
    const l = await labWithMedia('0'.repeat(64));
    await l.phone();
    await round(l, ['sws/index.html?fake=200']);
    const dir = join(l.dir, (await finished(l))?.bank ?? '');
    const meta = v.parse(Meta, JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')));
    expect(meta.media).toEqual([{ file: DEFAULT_SRC, sha256: SHA, matchesManifest: false }]);
    expect(meta.link).toBe('wifi');
  });

  it('is not banked when it played a file media/manifest.json does not list', async () => {
    const l = await labWithMedia();
    await l.phone();
    await round(l, ['sws/index.html?fake=200&src=media.mkv']);
    const last = await finished(l);
    expect(last).toMatchObject({
      outcome: 'done',
      bank: expect.stringMatching(/^Not banked: media\.mkv is not a test file/),
    });
    expect(existsSync(join(l.dir, 'results'))).toBe(false);
  });

  it('is not banked when aborted', async () => {
    const l = await labWithMedia();
    await l.phone();
    await round(l, ['sws/index.html?fake=hang']);
    await l.ctl.round.abort({});
    expect(await finished(l)).toMatchObject({ outcome: 'aborted', bank: 'Not banked: the round was aborted.' });
  });

  it('is refused unless it names its link', async () => {
    const l = await labWithMedia();
    await l.phone();
    const [error] = await safe(l.ctl.round.start({ name: 'r1', pages: ['sws/index.html?fake=200'] }));
    // tools/run.ts prints the issues oRPC sends with it.
    expect(JSON.stringify((error as { data?: unknown } | null)?.data)).toMatch(/Name the link: sim, or link wifi/);
  });
});

describe('bankRound', () => {
  const plan: LabEvent = {
    type: 'plan',
    round: 'x',
    label: 'X',
    tests: [{ test: 't1', page: 'sws/index.html', label: 'S' }],
  };
  const at = '2026-12-03T10:00:00.000Z';

  it('refuses events that name a host, a home path or a user agent', async () => {
    // Built from parts, so gitleaks doesn't flag the test itself.
    const leaks = [['mac', 'tail1234', 'ts', 'net'].join('.'), ['', 'Users', 'someone', 'x'].join('/'), 'Mozilla/5.0'];
    for (const line of leaks) {
      const events: Stored[] = [
        { ...plan, at },
        { type: 'debug', src: 'log', line, at },
      ];
      const r = await bankRound(
        { results: '/nonexistent', www: '/nonexistent', manifest: '/nonexistent' },
        {
          name: 'x',
          label: 'X',
          events,
          link: 'wifi',
          sim: null,
          commit: null,
          device: 'iPhone',
        },
      );
      expect(r).toMatchObject({ ok: false, why: expect.stringMatching(/^Its events name something private/) });
    }
  });
});

describe('the meta.json schema', () => {
  const meta = {
    round: 'r1',
    label: 'R',
    started: '2026-12-03T10:00:00.000Z',
    link: 'wifi',
    sim: null,
    variants: [{ page: 'sws/index.html', arm: 'sws2', label: 'Safari' }],
    commit: null,
    device: 'iPhone',
    media: [{ file: DEFAULT_SRC, sha256: SHA, matchesManifest: true }],
  };
  it('accepts a round as the bank writes it', () => {
    expect(v.safeParse(Meta, meta).success).toBe(true);
  });
  it('refuses a full user agent, an unknown field, a file outside media/ and an unknown link', () => {
    for (const bad of [
      { ...meta, device: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0)' },
      { ...meta, host: 'mac.local' },
      { ...meta, media: [{ ...meta.media[0], file: '../private.mkv' }] },
      { ...meta, link: 'ethernet' },
    ])
      expect(v.safeParse(Meta, bad).success).toBe(false);
  });
});

// A banked round with one startup per jump plan, for pooling.
const derived = (
  id: string,
  link: LinkKind,
  sha: string,
  jumps = [60, 120],
  started = `2026-12-03T10:00:0${id.length % 10}.000Z`,
): Derived => {
  const meta: Meta = {
    round: id,
    label: id,
    started,
    link,
    sim: link === 'sim' ? { delayMs: 300, jitterMs: 150, slowPct: 0, bwKbps: 15_000 } : null,
    variants: [{ page: 'sws/index.html', arm: 'sws2', label: 'Safari' }],
    commit: null,
    device: 'iPhone',
    media: [{ file: DEFAULT_SRC, sha256: sha, matchesManifest: true }],
  };
  const round: BankRound = { id, meta, jumps: [jumps], summary: [] };
  return { round, rows: [{ time: '', arm: 'sws2', kind: 'start', to: null, ms: 1000, failed: false }] };
};

describe('pools', () => {
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);

  it('keeps desktop WebKit and iPhone rounds in separate pools', () => {
    const phone = derived('phone', 'sim', A);
    const desktop = derived('desktop', 'sim', A);
    desktop.round.meta.device = 'desktop-webkit';
    expect(pools([phone, desktop])).toEqual([]);

    const again = derived('desktop-again', 'sim', A, undefined, '2026-12-03T11:00:00.000Z');
    again.round.meta.device = desktop.round.meta.device;
    expect(pools([phone, desktop, again]).map((p) => p.rounds)).toEqual([['desktop-again', 'desktop']]);
  });

  it('pools rounds with the same media, link and jumps, newest first', () => {
    const ps = pools([
      derived('old', 'wifi', A, [60, 120], '2026-12-03T09:00:00.000Z'),
      derived('new', 'wifi', A, [60, 120], '2026-12-03T11:00:00.000Z'),
    ]);
    expect(ps.map((p) => p.rounds)).toEqual([['new', 'old']]);
    expect(ps[0]?.summary[0]).toMatchObject({ arm: 'sws2', runs: 2 });
  });

  it('never pools rounds with different media, link or jumps', () => {
    expect(pools([derived('a', 'wifi', A), derived('b', 'wifi', B)])).toEqual([]);
    expect(pools([derived('a', 'wifi', A), derived('b', 'cellular', A)])).toEqual([]);
    expect(pools([derived('a', 'wifi', A), derived('b', 'sim', A)])).toEqual([]);
    expect(pools([derived('a', 'wifi', A, [60]), derived('b', 'wifi', A, [90])])).toEqual([]);
  });

  it('for any rounds, every pool shares one media hash and one link', () => {
    const arb = fc.array(
      fc.record({ link: fc.constantFrom<LinkKind>('sim', 'wifi', 'cellular'), sha: fc.constantFrom(A, B) }),
      { maxLength: 12 },
    );
    fc.assert(
      fc.property(arb, (rs) => {
        const ds = rs.map((r, i) => derived(`r${i}`, r.link, r.sha));
        const byId = new Map(ds.map((d) => [d.round.id, d.round.meta]));
        for (const p of pools(ds)) {
          const metas = p.rounds.map((id) => byId.get(id));
          expect(new Set(metas.map((m) => m?.link)).size).toBe(1);
          expect(new Set(metas.map((m) => m?.media[0]?.sha256)).size).toBe(1);
          expect(p.rounds.length).toBeGreaterThan(1);
        }
        const pooled = pools(ds).flatMap((p) => p.rounds);
        expect(new Set(pooled).size).toBe(pooled.length);
      }),
    );
  });
});

describe('results/FINDINGS.md', () => {
  it('reads each finding with the rounds it names', () => {
    const md =
      '# Findings\n\n`- <what>. Rounds: <id>`\n\n- Exact ranges win on Wi-Fi. Rounds: 2026-12-03-a, 2026-12-03-b\n';
    expect(findings(md)).toEqual([{ text: 'Exact ranges win on Wi-Fi.', rounds: ['2026-12-03-a', '2026-12-03-b'] }]);
  });
});
