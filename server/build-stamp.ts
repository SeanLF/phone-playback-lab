// What the pages in www/ are built from, by content rather than by commit, so a commit that leaves the
// pages' sources alone (docs, server code, results) needs no rebuild, and an uncommitted edit to them is
// still seen. rolldown.config.ts stamps www/build.json with three hashes; the server's preflight compares
// them (server/preflight.ts):
//   build  the page sources (sourcesHash below), computed again from the tree at each preflight
//   shell  the phone's remote loader's own built files (www/remote-loader.js, remote.html): the Start
//          button and the wake lock. The phone needs a reload (and a tap) only when these change
//   app    the remote's app (www/remote-app.js, remote-app.css, lab.css): the control stream, pill and
//          frames. The server announces it to the phone, which swaps the app in place (ui/remote-loader.ts)
// Each test page reports `build` as it starts (ui/report.ts), and the runner fails a test whose page
// is from another build than its round's (server/runner.ts).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { LabEvent } from '../ui/events.ts';

export interface Stamp {
  build: string;
  shell: string;
  app: string;
}

// The playsvideo checkout next to this repo: the byte-range branch's sources (bundled into the Service
// Worker) and the built player the baseline page (psvm) bundles. rolldown.config.ts reads them from here.
// Both bundle mediabunny as the branch's node_modules resolves it (a sibling checkout, through a link).
export const playsvideo = (repo: string) => ({
  src: join(repo, '../playsvideo/.variants/wt-br/src'),
  build: join(repo, '../playsvideo/.variants/armwin4'),
  mediabunny: join(repo, '../playsvideo/.variants/wt-br/node_modules/mediabunny/dist'),
});

// Everything rolldown.config.ts reads to make www/, in this repo: the browser code, the pages and styles
// served as they are, the config and the dependency versions. Tests and results/ are not page sources
// (the server rewrites the results page's data itself after banking a round). PATHSPECS is the same set
// for git.
const DIRS: [dir: string, keep: (file: string) => boolean][] = [
  ['ui', (f) => !f.endsWith('.test.ts')],
  ['spikes', (f) => !f.endsWith('.test.ts')],
  ['www', (f) => f.endsWith('.html') || f.endsWith('.css')],
];
const FILES = ['rolldown.config.ts', 'package.json', 'pnpm-lock.yaml', 'tsconfig.json'];
const PATHSPECS = [
  'ui',
  'spikes',
  ':(glob)www/**/*.html',
  ':(glob)www/**/*.css',
  ...FILES,
  ':(exclude,glob)**/*.test.ts',
];

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

// File hashes by path, reused while a file's size and mtime stay the same: preflight runs at every
// round.status.
const seen = new Map<string, { size: number; mtimeMs: number; hash: string }>();
function fileHash(path: string): string | null {
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(path);
  } catch {
    return null; // tracked but deleted: it drops out of the list, which changes the hash
  }
  const hit = seen.get(path);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.hash;
  const hash = sha(readFileSync(path));
  seen.set(path, { size: st.size, mtimeMs: st.mtimeMs, hash });
  return hash;
}

const walk = (dir: string): string[] => {
  try {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => join(d.parentPath, d.name));
  } catch {
    return []; // no such folder (no playsvideo checkout: the build fails anyway)
  }
};

// The page sources' hash: each file's path and content as it is on disk, committed or not, plus every
// file in the playsvideo folders (a missing folder adds nothing). A walk, not git: a few ms (git
// ls-files took 135 ms, and preflight runs every second while a round measures).
export function sourcesHash(repo: string): string {
  const psv = playsvideo(repo);
  const files = [
    ...DIRS.flatMap(([dir, keep]) => walk(join(repo, dir)).filter(keep)),
    ...FILES.map((f) => join(repo, f)),
    ...[psv.src, psv.build, psv.mediabunny].flatMap(walk),
  ].map((p) => relative(repo, p));
  const lines = files.sort().flatMap((f) => {
    const h = fileHash(join(repo, f));
    return h ? [`${f}\0${h}`] : [];
  });
  return sha(lines.join('\n'));
}

// Whether this repo's page sources have changes no commit holds (untracked files included): a round's
// results name its commit, so they must be in it. 100+ ms, so only at round.start.
export const uncommittedSources = (repo: string): boolean =>
  execFileSync('git', ['status', '--porcelain', '--', ...PATHSPECS], { cwd: repo, encoding: 'utf8' }).trim() !== '';

// The hash of the shell's or the app's built files (with the placeholder their hash then replaces).
export const partsHash = (parts: (string | Buffer)[]) => sha(parts.map((p) => sha(p)).join('\n'));

const HASH = /^[0-9a-f]{64}$/;

export function readStamp(www: string): Stamp | null {
  try {
    const s = JSON.parse(readFileSync(join(www, 'build.json'), 'utf8')) as Partial<Stamp>;
    const ok = (h: unknown): h is string => typeof h === 'string' && HASH.test(h);
    return ok(s.build) && ok(s.shell) && ok(s.app) ? { build: s.build, shell: s.shell, app: s.app } : null;
  } catch {
    return null;
  }
}

export const writeStamp = (www: string, s: Stamp) => writeFileSync(join(www, 'build.json'), `${JSON.stringify(s)}\n`);

// Why a test's page is stale, or null: its build (test-build) isn't the round's, or a result (first
// picture, a jump, done) comes before it said any (`before`: the round's events so far). Safari can serve
// a page from its cache, and www/ can be rebuilt mid-round.
export function stalePage(
  round: string,
  before: readonly LabEvent[],
  e: LabEvent,
): { test: string; why: string } | null {
  if (e.type === 'test-build')
    return e.build === round
      ? null
      : {
          test: e.test,
          why: `Stale page: from page sources ${e.build.slice(0, 9)}, the round's are ${round.slice(0, 9)}.`,
        };
  const said = (test: string) => before.some((x) => x.type === 'test-build' && x.test === test);
  if ((e.type === 'startup' || e.type === 'jump' || e.type === 'test-done') && !said(e.test))
    return { test: e.test, why: 'Stale page: it never said which build it is from.' };
  return null;
}
