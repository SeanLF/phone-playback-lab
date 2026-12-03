// Runs the rVFC-after-seek reproduction (spikes/rvfc-repro, #29) in desktop engines, several times each.
// Makes the streams once from the CC test file into runs/rvfc-repro/media/ (never committed), serves them and the
// page from 127.0.0.1:47950 (its own port, not the lab's), and appends each run's result to
// runs/rvfc-repro/<engine>-<stream>.jsonl.
//   node tools/rvfc-repro.ts --source <long-h264-eac3.mkv> --engine webkit|chromium|chrome|safari --stream hls|hls-aac|mp4 --runs 5
// --engine none only serves the page and streams, for another device (put a proxy such as `tailscale serve` in
// front), until stopped.
// Streams: hls = fMP4 HLS, video and E-AC-3 copied (as the lab's Service Worker serves them, 2 s target);
// hls-aac = the same with AAC audio; mp4 = one progressive MP4 (faststart, AAC), no HLS.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { chromium, webkit } from 'playwright';
import { fileRoutes } from '../server/files.ts';

const { values: args } = parseArgs({
  options: {
    source: { type: 'string', default: 'www/media/long-h264-eac3.mkv' },
    engine: { type: 'string', default: 'webkit' },
    stream: { type: 'string', default: 'hls' },
    runs: { type: 'string', default: '3' },
    seeks: { type: 'string' },
    // ms added to every media request, plus up to half as much again at random (the lab's bad link: 300)
    delay: { type: 'string', default: '0' },
  },
});
const PORT = 47950;
const DRIVER_PORT = 47951;
const OUT = 'runs/rvfc-repro';
const MEDIA = join(OUT, 'media');
const STREAMS: Record<string, string> = { hls: 'hls/index.m3u8', 'hls-aac': 'hls-aac/index.m3u8', mp4: 'aac.mp4' };

const ffmpeg = (...a: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], { stdio: 'inherit' });
const hls = (input: string, dir: string, audio: string[]) => {
  mkdirSync(join(MEDIA, dir), { recursive: true });
  ffmpeg(
    ...['-i', input, '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', ...audio, '-f', 'hls', '-hls_time', '2'],
    ...['-hls_playlist_type', 'vod', '-hls_flags', 'independent_segments', '-hls_segment_type', 'fmp4'],
    ...['-hls_fmp4_init_filename', 'init.mp4', '-hls_segment_filename', join(MEDIA, dir, 'seg-%d.m4s')],
    join(MEDIA, dir, 'index.m3u8'),
  );
};

function makeMedia(source: string): void {
  if (!existsSync(source)) throw new Error(`${source} is missing: run \`mise run media\` or pass --source`);
  const aac = join(MEDIA, 'aac.mp4');
  if (!existsSync(aac)) {
    mkdirSync(MEDIA, { recursive: true });
    ffmpeg(
      ...['-i', source, '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k'],
      '-movflags',
      '+faststart',
      aac,
    );
  }
  if (!existsSync(join(MEDIA, 'hls/index.m3u8'))) hls(source, 'hls', ['-c:a', 'copy']);
  if (!existsSync(join(MEDIA, 'hls-aac/index.m3u8'))) hls(aac, 'hls-aac', ['-c:a', 'copy']);
}

// The lab's file server (byte ranges, no bad link): /m/… from the media folder, everything else from www/.
const NO_LINK = { delayMs: 0, jitterMs: 0, slowPct: 0, bwKbps: 0 };
const media = fileRoutes(MEDIA, NO_LINK);
const pages = fileRoutes('www', NO_LINK);
const app = new Hono();
const delay = Number(args.delay);
app.all('/m/*', async (c) => {
  if (delay) await sleep(delay * (1 + Math.random() / 2));
  const url = new URL(c.req.url);
  url.pathname = url.pathname.slice(2);
  return media.fetch(new Request(url, c.req.raw));
});
app.all('*', (c) => pages.fetch(c.req.raw));

interface Result {
  userAgent: string;
  verdict?: string;
  error?: string;
  rows?: { target: number; rvfc: number; oneShot: boolean; canvasChanges: number }[];
}

async function playwrightRun(engine: string, url: string): Promise<Result> {
  const browser =
    engine === 'webkit'
      ? await webkit.launch()
      : await chromium.launch(engine === 'chrome' ? { channel: 'chrome' } : {});
  try {
    const page = await browser.newPage();
    await page.goto(url);
    const handle = await page.waitForFunction('window.rvfcResult', null, {
      timeout: 180000,
    });
    return (await handle.jsonValue()) as Result;
  } finally {
    await browser.close();
  }
}

// Safari through safaridriver (WebDriver): one session per run.
async function webdriver(method: string, path: string, body?: unknown): Promise<{ value: unknown }> {
  const init: RequestInit = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await fetch(`http://127.0.0.1:${DRIVER_PORT}${path}`, init);
  const json = (await r.json()) as { value: unknown };
  if (!r.ok) throw new Error(`safaridriver ${method} ${path}: ${JSON.stringify(json.value)}`);
  return json;
}

async function safariRun(url: string): Promise<Result> {
  const { value } = await webdriver('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } });
  const id = (value as { sessionId: string }).sessionId;
  try {
    await webdriver('POST', `/session/${id}/url`, { url });
    for (let t = 0; t < 180; t++) {
      const r = await webdriver('POST', `/session/${id}/execute/sync`, {
        script: 'return window.rvfcResult',
        args: [],
      });
      if (r.value) return r.value as Result;
      await sleep(1000);
    }
    throw new Error('no result in 180 s');
  } finally {
    await webdriver('DELETE', `/session/${id}`);
  }
}

async function startDriver(): Promise<ChildProcess> {
  const driver = spawn('safaridriver', ['-p', String(DRIVER_PORT)], { stdio: ['ignore', 'inherit', 'inherit'] });
  for (let t = 0; t < 50; t++) {
    if (driver.exitCode !== null) throw new Error(`safaridriver exited with ${driver.exitCode}`);
    const up = await fetch(`http://127.0.0.1:${DRIVER_PORT}/status`).then(
      () => true,
      () => false,
    );
    if (up) return driver;
    await sleep(200);
  }
  driver.kill();
  throw new Error('safaridriver did not answer in 10 s');
}

const stream = STREAMS[args.stream];
if (!stream) throw new Error(`--stream is one of ${Object.keys(STREAMS).join(', ')}`);
makeMedia(args.source);
const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
  const s = serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' }, () => resolve(s));
});
const driver = args.engine === 'safari' ? await startDriver() : null;
const query = new URLSearchParams({ src: `/m/${stream}` });
if (args.seeks) query.set('seeks', args.seeks);
const url = `http://127.0.0.1:${PORT}/rvfc-repro/?${query}`;
if (args.engine === 'none') {
  console.log(`serving ${url} until stopped`);
  await new Promise(() => {});
}
const log = join(
  OUT,
  `${args.engine}-${args.stream}${args.seeks ? `-${args.seeks.replaceAll(',', '-')}` : ''}${delay ? `-delay${delay}` : ''}.jsonl`,
);
let stopped = 0;
let failed = 0;
const runs = Number(args.runs);
try {
  for (let i = 1; i <= runs; i++) {
    const result = await (driver ? safariRun(url) : playwrightRun(args.engine, url)).catch(
      (e: Error): Result => ({ userAgent: '', error: e.message }),
    );
    appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), run: i, url, ...result })}\n`);
    if (/^(rVFC fired for |no frame callback near)/.test(result.verdict ?? '')) stopped++;
    if (result.error) failed++;
    const counts = result.rows?.map((r) => `${r.target}s:${r.rvfc}/${r.canvasChanges}${r.oneShot ? '' : '!'}`) ?? [];
    // target:callbacks/canvas changes, ! when the request made before the seek never fired
    console.log(`run ${i}: ${result.error ?? result.verdict}  ${counts.join(' ')}`);
  }
  console.log(
    `${args.engine} ${args.stream}: rVFC fell behind the picture in ${stopped} of ${runs - failed} runs; ${failed} failed to run (${log})`,
  );
} finally {
  driver?.kill();
  server.close();
}
