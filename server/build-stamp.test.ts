// Pages are identified by content, not by commit (server/build-stamp.ts). End to end on the fake remote
// (server/lab-harness.ts), over a real tree in a temporary folder: a change that leaves the page sources
// alone (all a docs-only commit does to the tree; the stamp never reads git) needs no rebuild and no
// reload; a test page's change needs a rebuild only; the remote's own change needs a reload; a stale test
// page fails its test.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LabEvent } from '../ui/events.ts';
import { sourcesHash, stalePage, writeStamp } from './build-stamp.ts';
import { type Lab, OLD_SRC, round, SRC, start, status, stopAll, until } from './lab-harness.ts';

afterEach(stopAll);

// A repo's tree: a test page, the remote's loader and app, and a doc.
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lab-repo-'));
  const put = (f: string, text: string) => {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), text);
  };
  put('ui/sws.ts', 'export const page = 1;\n');
  put('ui/remote-loader.ts', 'export const loader = 1;\n');
  put('ui/remote-app.ts', 'export const app = 1;\n');
  put('www/remote.html', '<script type="module" src="/remote-loader.js"></script>\n');
  put('www/sws/index.html', '<script type="module" src="page.js"></script>\n');
  put('docs/decisions.md', '# Decisions\n');
  return dir;
}
const edit = (dir: string, f: string) => writeFileSync(join(dir, f), `${readFileSync(join(dir, f), 'utf8')}// edit\n`);

// What `mise run build` writes, for this tree. The shell stands in for rolldown.config.ts's hash of the
// remote's built files: here, of the remote's sources.
const build = (dir: string) => {
  const shell = createHash('sha256');
  for (const f of ['ui/remote-loader.ts', 'www/remote.html']) shell.update(readFileSync(join(dir, f)));
  const app = createHash('sha256')
    .update(readFileSync(join(dir, 'ui/remote-app.ts')))
    .digest('hex');
  writeStamp(join(dir, 'www'), { build: sourcesHash(dir), shell: shell.digest('hex'), app });
};

// What a round would be refused for now, and the remote reloads the Mac asked for so far.
const refused = async (l: Lab) => (await status(l)).refusals.map((r) => r.check);
const reloads = (f: { messages: { go: string }[] }) => f.messages.filter((m) => m.go === 'reload-remote').length;

async function lab() {
  const dir = repo();
  build(dir);
  const l = await start({ repo: dir, www: join(dir, 'www'), sources: () => sourcesHash(dir), stamp: null });
  const f = await l.phone();
  return { dir, l, f };
}

async function runs(l: Lab, name: string): Promise<string[]> {
  await l.ctl.round.start({ name, pages: ['sws/index.html?fake=200'], link: 'wifi' });
  await until(
    () => status(l),
    (s) => s.last?.name === name,
  );
  return l.results(name).round?.tests.map((t) => t.status) ?? [];
}

describe('pages identified by content', () => {
  it('a change to docs only: no rebuild, no reload', async () => {
    const { dir, l, f } = await lab();
    edit(dir, 'docs/decisions.md');
    expect(await refused(l)).toEqual([]);
    expect(await runs(l, 'docs')).toEqual(['done']);
    expect(reloads(f)).toBe(0);
  });

  it('an uncommitted change to a test page: refused until rebuilt, then runs with no reload', async () => {
    const { dir, l, f } = await lab();
    edit(dir, 'ui/sws.ts');
    expect(await refused(l)).toEqual(['build']);
    build(dir);
    expect(await refused(l)).toEqual([]);
    expect(await runs(l, 'page')).toEqual(['done']);
    expect(reloads(f)).toBe(0);
  });

  it("a change to the remote's loader: refused until rebuilt, then until the phone's remote reloads", async () => {
    const { dir, l } = await lab();
    edit(dir, 'ui/remote-loader.ts');
    expect(await refused(l)).toEqual(['build']);
    build(dir);
    expect(await refused(l)).toEqual(['page']);
    await l.ctl.phone.reload({});
    await until(
      () => refused(l),
      (r) => r.length === 0,
    );
  });
});

describe('a stale test page', () => {
  it('fails its test, naming both builds', async () => {
    const l = await start();
    await l.phone('awake', { pages: OLD_SRC });
    await round(l, ['sws/index.html?fake=200']);
    await until(
      () => status(l),
      (s) => s.last !== null,
    );
    const t = l.results('r1').round?.tests[0];
    expect(t).toMatchObject({
      status: 'failed',
      reason: "Stale page: from page sources ddddddddd, the round's are ccccccccc.",
    });
  });

  it('fails a result that comes before any build', () => {
    const startup: LabEvent = {
      type: 'startup',
      test: 't1',
      arm: 'a',
      firstFrameMs: 400,
      clock: 'presented',
      duration: 60,
      jumps: [],
    };
    expect(stalePage(SRC, [], startup)?.why).toBe('Stale page: it never said which build it is from.');
    expect(stalePage(SRC, [{ type: 'test-build', test: 't1', build: SRC }], startup)).toBeNull();
    expect(stalePage(SRC, [{ type: 'test-build', test: 't2', build: SRC }], startup)).not.toBeNull();
  });
});

describe('sourcesHash', () => {
  it('sees uncommitted and untracked page sources, not tests or other files', () => {
    const dir = repo();
    const before = sourcesHash(dir);
    writeFileSync(join(dir, 'ui/sws.test.ts'), 'test\n');
    writeFileSync(join(dir, 'www/notes.txt'), 'x\n');
    edit(dir, 'docs/decisions.md');
    expect(sourcesHash(dir)).toBe(before);
    writeFileSync(join(dir, 'ui/new.ts'), 'export {};\n');
    expect(sourcesHash(dir)).not.toBe(before);
  });
});
