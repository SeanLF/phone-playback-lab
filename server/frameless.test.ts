// Tests without an iframe (frame=0, #34), end to end on the fake remote (server/lab-harness.ts): the runner
// sends them as any page, the remote runs them in its own document by ui/slots.ts's rule, and the round's
// events, its comparison and the results bank keep them apart from framed tests.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mount } from '../ui/slots.ts';
import { round, start, status, stopAll, until } from './lab-harness.ts';

afterEach(stopAll);

// The default test file, as `mise run media` lists it, so the round can be banked.
function withMedia(l: Awaited<ReturnType<typeof start>>) {
  const bytes = Buffer.from('not really a film');
  mkdirSync(join(l.www, 'media'), { recursive: true });
  writeFileSync(join(l.www, 'media', 'long-h264-eac3.mkv'), bytes);
  mkdirSync(join(l.dir, 'media'), { recursive: true });
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  writeFileSync(
    join(l.dir, 'media', 'manifest.json'),
    JSON.stringify({ files: [{ file: 'media/long-h264-eac3.mkv', sha256 }] }),
  );
}

const done = (l: Awaited<ReturnType<typeof start>>) =>
  until(
    () => status(l),
    (s) => s.last !== null,
  );

describe('a test without an iframe', () => {
  it('runs from the remote at /sws/remote.html, is told apart from the framed test, and is banked as such', async () => {
    const l = await start();
    withMedia(l);
    const f = await l.phone('awake', { path: '/sws/remote.html' });
    const pages = ['sws/index.html?fake=600', 'sws/index.html?frame=0&fake=600', 'sws/index.html?fake=600'];
    await round(l, pages);
    const s = await done(l);
    expect(s.last).toMatchObject({ outcome: 'done' });

    // The remote got the page as planned, with its test id; the next page unmounted it before starting.
    const { events, round: r } = l.results('r1');
    const sent = f.messages.map((m) => m.go).filter((go) => go.startsWith('sws/'));
    const frameless = r?.tests[1];
    expect(sent[1]).toBe(`sws/index.html?frame=0&fake=600&r=${frameless?.test}`);
    expect(r?.tests.map((t) => t.status)).toEqual(['done', 'done', 'done']);
    const arms = events.flatMap((e) => (e.type === 'startup' ? [[e.test, e.arm]] : []));
    expect(arms).toEqual(r?.tests.map((t, i) => [t.test, i === 1 ? 'fake-frameless' : 'fake']));
    expect(s.last?.summary.map((x) => x.arm)).toEqual(['fake', 'fake-frameless']);

    const meta = JSON.parse(readFileSync(join(l.dir, s.last?.bank ?? '-', 'meta.json'), 'utf8'));
    expect(meta.variants).toEqual([
      { page: 'sws/index.html?fake=600', arm: 'sws2-chain', label: 'Safari, frame-callback chain, fake=600' },
      {
        page: 'sws/index.html?frame=0&fake=600',
        arm: 'sws2-frameless-chain',
        label: 'Safari, no iframe, frame-callback chain, fake=600',
      },
    ]);
  });

  it('fails at once, saying where the remote must be, when the remote is outside the Service Worker scope', async () => {
    const l = await start();
    await l.phone();
    await round(l, ['sws/index.html?frame=0&fake=300', 'sws/index.html?fake=300']);
    await done(l);
    const r = l.results('r1').round;
    expect(r?.tests.map((t) => t.status)).toEqual(['failed', 'done']);
    expect(JSON.stringify(l.results('r1').events)).toContain('needs the remote at /sws/remote.html');
  });

  it('is refused with tests at once', async () => {
    const l = await start();
    await l.phone('awake', { path: '/sws/remote.html' });
    const [error] = await round(l, ['sws/index.html?frame=0', 'sws/index.html'], { concurrency: 2 });
    expect(error?.message).toMatch(/Input validation failed/);
    expect(JSON.stringify((error as { data?: unknown })?.data)).toContain('runs one test at a time');
  });

  it('serves the remote at /sws/remote.html too', async () => {
    const l = await start();
    writeFileSync(join(l.www, 'remote.html'), '<!doctype html><title>Test remote</title>');
    const [a, b] = await Promise.all(['/remote.html', '/sws/remote.html'].map((p) => fetch(l.url + p)));
    expect(b?.status).toBe(200);
    expect(await b?.text()).toBe(await a?.text());
  });
});

describe('mount', () => {
  const one = { slot: 0, of: 1 };
  it('keeps framed pages in the frame, wherever the remote is', () => {
    expect(mount('psvm/index.html?r=t1', one, '/remote.html')).toEqual({ kind: 'frame' });
    expect(mount('sws/index.html?frame=1', { slot: 1, of: 2 }, '/sws/remote.html')).toEqual({ kind: 'frame' });
  });
  it('runs the Service Worker page frameless from inside its scope, alone', () => {
    expect(mount('sws/index.html?frame=0&r=t1', one, '/sws/remote.html')).toEqual({
      kind: 'frameless',
      module: '/sws/test.js',
    });
    expect(mount('sws/?frame=0', one, '/sws/remote.html')).toMatchObject({ kind: 'frameless' });
    expect(mount('sws/index.html?frame=0', { slot: 0, of: 2 }, '/sws/remote.html')).toMatchObject({
      kind: 'refused',
    });
  });
  it('refuses pages that have no frameless version', () => {
    expect(mount('psvm/index.html?frame=0', one, '/sws/remote.html')).toEqual({
      kind: 'refused',
      why: "/psvm/index.html can't run without an iframe; only sws/index.html can.",
    });
  });
});
