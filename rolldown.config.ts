// Builds every browser script from TypeScript into www/ (git-ignored outputs).
// Pages are ES modules; Service Workers are classic scripts (IIFE) at fixed paths.
import { cpSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin, type RolldownOptions } from 'rolldown';
import { writeBankPages } from './server/bank-pages.ts';
import { playsvideo, shellHash, sourcesHash, writeStamp } from './server/build-stamp.ts';

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
// playsvideo sources: the byte-range branch for the Service Worker, the built current player for psvm.
const { src: PSV_SRC, build: PSV_BUILD } = playsvideo(at('.'));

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

// What the pages are built from, by content (server/build-stamp.ts): BUILD, the hash of the page sources,
// which every test page reports as it starts (LAB_BUILD); and the hash of the remote's own built files,
// which the remote reports (LAB_SHELL). The remote's script can't hold its own hash, so it is built with a
// placeholder, hashed with it, and the hash then replaces it. www/build.json records both, for preflight.
const BUILD = sourcesHash(at('.'));
const SHELL_PLACEHOLDER = 'lab-shell-placeholder';
let shell = '';
const stamp: Plugin = {
  name: 'build-stamp',
  generateBundle(_, bundle) {
    const chunks = Object.values(bundle)
      .flatMap((c) => (c.type === 'chunk' ? [c] : []))
      .sort((a, b) => a.fileName.localeCompare(b.fileName));
    const code = chunks.map((c) => c.code).join('\n');
    // With the build hash in it, every page-source change would change the shell and need a reload.
    if (code.includes(BUILD)) this.error('The remote embeds the page sources hash (LAB_BUILD): it must not.');
    if (code.split(SHELL_PLACEHOLDER).length !== 2) this.error('The remote must hold LAB_SHELL exactly once.');
    shell = shellHash([code, readFileSync(at('www/remote.html')), readFileSync(at('www/lab.css'))]);
    for (const c of chunks) c.code = c.code.replace(SHELL_PLACEHOLDER, shell);
  },
  writeBundle() {
    writeStamp(at('www'), { build: BUILD, shell });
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
  transform: { define: { LAB_BUILD: JSON.stringify(BUILD), LAB_SHELL: JSON.stringify(SHELL_PLACEHOLDER) } },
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
  page({ page: 'ui/sws-page.ts' }, 'www/sws'),
  // ui/sws.ts alone, for the remote to import and run without an iframe (ui/slots.ts): a build of its own, so
  // each import of it gets a fresh copy of every module, as a page in an iframe does.
  page({ test: 'ui/sws.ts' }, 'www/sws'),
  page({ page: 'ui/swhold.ts' }, 'www/swhold'),
  page({ compare: 'ui/compare.ts' }, 'www/compare'),
  page({ run: 'ui/run.ts' }, 'www/run'),
  page({ page: 'ui/views-page.ts' }, 'www/views'),
  page({ results: 'ui/results.ts' }, 'www/results', {}, [bank]),
  page(
    { psvm: 'ui/psvm.ts', worker: `${PSV_BUILD}/worker.js`, 'transcode-worker': `${PSV_BUILD}/transcode-worker.js` },
    'www/psvm',
    { playsvideo: `${PSV_BUILD}/index.js` },
    [copyVendor],
  ),
  // The WebKit bug reproduction (#29): standalone and unminified, so its bundle can be attached to the report.
  {
    input: 'spikes/rvfc-repro/page.ts',
    platform: 'browser',
    output: { file: 'www/rvfc-repro/page.js', format: 'esm' },
  },
  worker('spikes/sw-hls/sw.ts', 'www/sws/sw.js'),
  worker('spikes/swhold/sw.ts', 'www/swhold/sw.js'),
]);
