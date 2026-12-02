// Builds every browser script from TypeScript into www/ (git-ignored outputs).
// Pages are ES modules; Service Workers are classic scripts (IIFE) at fixed paths.
import { execFileSync } from 'node:child_process';
import { cpSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin, type RolldownOptions } from 'rolldown';
import { writeBankPages } from './server/bank-pages.ts';

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
// playsvideo sources: the byte-range branch for the Service Worker, the built current player for psvm.
const PSV_SRC = at('../playsvideo/.variants/wt-br/src');
const PSV_BUILD = at('../playsvideo/.variants/armwin4');

// The engine loads ffmpeg at run time from new URL('../vendor/ffmpeg-core-audio/…', import.meta.url),
// i.e. www/vendor/ next to www/psvm/. Bundlers leave that URL alone and don't copy what it points
// at, so the build copies the folder; without it any transcoded audio track (AC3, E-AC3, DTS, Opus…)
// fails with "Importing a module script failed" (Safari) / "Failed to fetch dynamically imported module".
const copyVendor: Plugin = {
  name: 'copy-playsvideo-vendor',
  writeBundle() {
    cpSync(`${PSV_BUILD}/vendor`, at('www/vendor'), { recursive: true });
  },
};

// What the pages are built from: HEAD, '+dirty' when the page sources have uncommitted changes. The
// remote reports it (LAB_BUILD) and www/build.json records it, so the server's preflight can refuse a
// round on pages that aren't HEAD's (server/preflight.ts).
const git = (...args: string[]) => execFileSync('git', args, { cwd: at('.'), encoding: 'utf8' }).trim();
const BUILD = `${git('rev-parse', 'HEAD')}${git('status', '--porcelain', '--', 'ui', 'spikes', 'rolldown.config.ts') ? '+dirty' : ''}`;
const stamp: Plugin = {
  name: 'build-stamp',
  writeBundle() {
    writeFileSync(at('www/build.json'), `${JSON.stringify({ build: BUILD })}\n`);
  },
};

// The results page's data, from every round in results/ (server/bank-pages.ts): www/results/bank.json
// and each round's comparison data in www/data/.
const bank: Plugin = {
  name: 'results-bank',
  writeBundle() {
    writeBankPages(at('results'), at('www'));
  },
};

const page = (
  input: Record<string, string>,
  dir: string,
  alias: Record<string, string> = {},
  plugins: Plugin[] = [],
): RolldownOptions => ({
  input,
  plugins,
  resolve: { alias },
  transform: { define: { LAB_BUILD: JSON.stringify(BUILD) } },
  platform: 'browser',
  output: {
    dir,
    format: 'esm',
    entryFileNames: '[name].js',
    chunkFileNames: '[name]-[hash].js',
    minify: true,
  },
});
const worker = (input: string, file: string): RolldownOptions => ({
  input,
  resolve: { alias: { '@psv': PSV_SRC } },
  platform: 'browser',
  output: { file, format: 'iife', minify: true },
});

export default defineConfig([
  page({ remote: 'ui/remote.ts' }, 'www', {}, [stamp]),
  // its own build, so the code it shares with the remote stays inside each script, not a chunk in www/
  page({ idle: 'ui/idle.ts' }, 'www'),
  page({ page: 'ui/sws.ts' }, 'www/sws'),
  page({ page: 'ui/swhold.ts' }, 'www/swhold'),
  page({ compare: 'ui/compare.ts' }, 'www/compare'),
  page({ run: 'ui/run.ts' }, 'www/run'),
  page({ results: 'ui/results.ts' }, 'www/results', {}, [bank]),
  page(
    { psvm: 'ui/psvm.ts', worker: `${PSV_BUILD}/worker.js`, 'transcode-worker': `${PSV_BUILD}/transcode-worker.js` },
    'www/psvm',
    { playsvideo: `${PSV_BUILD}/index.js` },
    [copyVendor],
  ),
  worker('spikes/sw-hls/sw.ts', 'www/sws/sw.js'),
  worker('spikes/swhold/sw.ts', 'www/swhold/sw.js'),
]);
