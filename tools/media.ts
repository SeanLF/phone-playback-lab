// Builds the lab's test media (`mise run media`): downloads the Blender open movies listed in
// tools/media-recipes.ts into a cache outside the repo, checks each against its SHA-256, encodes the variants
// into www/media/ with ffmpeg, and writes media/manifest.json (what each file is, its licence and its hash).
//   mise run media [--force | --check] [--only FILE]
// --force re-encodes files that already exist. LAB_MEDIA_CACHE overrides the cache folder
// (default: ~/Library/Caches/phone-playback-lab). Media files are never committed (.gitignore).
// --check compares two short encodes in a temporary directory. Default: clip-h264-aac-frag.mp4.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { DEFAULT_SRC } from '../ui/test-media.ts';
import { FORMAT_VARIANTS } from './media-formats.ts';
import { VARIANTS as BASE_VARIANTS, SOURCES, type Source, type Variant } from './media-recipes.ts';

const VARIANTS = [...BASE_VARIANTS, ...FORMAT_VARIANTS];

const { values: opt } = parseArgs({
  options: { force: { type: 'boolean' }, check: { type: 'boolean' }, only: { type: 'string' } },
});
if (opt.check && opt.force) throw new Error('--check and --force are mutually exclusive');
const CACHE = process.env['LAB_MEDIA_CACHE'] || join(homedir(), 'Library/Caches/phone-playback-lab');
const OUT = 'www/media';
const MANIFEST = 'media/manifest.json';
const CHECK_SECONDS = 20;

function ffmpegVersion(): string {
  const r = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffmpeg not found: install it (brew install ffmpeg) and run again');
  return r.stdout.split('\n')[0] ?? '';
}

async function sha256(path: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}

// Downloads a source once, checks its hash, and returns the film's path (unzipped if the download is a zip).
async function film(s: Source): Promise<string> {
  const dir = join(CACHE, 'sources');
  mkdirSync(dir, { recursive: true });
  const download = join(dir, s.url.slice(s.url.lastIndexOf('/') + 1));
  if (!existsSync(download)) {
    console.log(`downloading ${s.title} (${(s.size / 1e6).toFixed(0)} MB) from ${s.url}`);
    const res = await fetch(s.url);
    if (!res.ok || !res.body) throw new Error(`${s.url}: HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(`${download}.part`));
    renameSync(`${download}.part`, download);
  }
  const got = await sha256(download);
  if (got !== s.sha256) throw new Error(`${download}: SHA-256 ${got}, expected ${s.sha256}; delete it and run again`);
  if (!s.inner) return download;
  const films = join(CACHE, 'films');
  const path = join(films, s.inner);
  if (!existsSync(path)) execFileSync('unzip', ['-o', '-q', download, s.inner, '-d', films], { stdio: 'inherit' });
  return path;
}

// Strip source metadata and chapters, and request bitexact output from the muxer and codecs.
const CLEAN = [
  '-map_metadata',
  '-1',
  '-map_chapters',
  '-1',
  '-fflags',
  '+bitexact',
  '-flags:v',
  '+bitexact',
  '-flags:a',
  '+bitexact',
];
const PICTURE = 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:-1:-1,setsar=1,fps=24,format=yuv420p';
const SOUND = 'aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';

// Every source normalised to one picture and sound format (1280×720 at 24 fps, letterboxed; stereo at
// 48 kHz) and played back to back.
function inputArgs(v: Variant, paths: Map<string, string>): string[] {
  const args: string[] = [];
  for (const id of v.from) {
    if (v.clipSec) args.push('-t', String(v.clipSec));
    args.push('-i', paths.get(id) ?? '');
  }
  const parts = v.from.map((_, i) => {
    const a = `[${i}:a:0]${SOUND}[a${i}]`;
    return v.video ? `[${i}:v:0]${PICTURE}[v${i}];${a}` : a;
  });
  const ins = v.from.map((_, i) => (v.video ? `[v${i}][a${i}]` : `[a${i}]`)).join('');
  const concat = `${ins}concat=n=${v.from.length}:v=${v.video ? 1 : 0}:a=1${v.video ? '[v]' : ''}[a]`;
  return [
    ...args,
    '-filter_complex',
    `${parts.join(';')};${concat}`,
    ...(v.video ? ['-map', '[v]'] : []),
    '-map',
    '[a]',
  ];
}

function encode(v: Variant, paths: Map<string, string>, dir: string): void {
  const out = join(dir, v.file);
  const tmp = join(dir, `.tmp-${v.file}`);
  console.log(`encoding ${v.file}`);
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-stats',
    '-y',
    ...inputArgs(v, paths),
    ...v.args,
    ...CLEAN,
    '-f',
    format(v.file),
    tmp,
  ];
  execFileSync('ffmpeg', args, { stdio: 'inherit' });
  renameSync(tmp, out);
}

async function check(v: Variant, paths: Map<string, string>): Promise<void> {
  const clip = { ...v, clipSec: Math.min(v.clipSec ?? CHECK_SECONDS, CHECK_SECONDS) };
  const dir = mkdtempSync(join(tmpdir(), 'phone-playback-media-'));
  try {
    console.log(`Checking the first ${clip.clipSec} s of each source for ${clip.file}`);
    const hashes = [];
    for (let run = 1; run <= 2; run++) {
      encode(clip, paths, dir);
      const hash = await sha256(join(dir, clip.file));
      hashes.push(hash);
      console.log(`Build ${run} SHA-256 ${hash}`);
    }
    if (hashes[0] !== hashes[1]) throw new Error(`${clip.file}: SHA-256 mismatch`);
    console.log(`${clip.file}: short encodes match`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const format = (file: string) =>
  ({ mkv: 'matroska', mka: 'matroska', mp4: 'mp4', m4a: 'ipod', webm: 'webm', mp3: 'mp3' })[
    file.slice(file.lastIndexOf('.') + 1)
  ] ?? 'matroska';

function durationSec(path: string): number {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', path],
    { encoding: 'utf8' },
  );
  return Math.round(Number(out.trim()) * 1000) / 1000;
}

async function writeManifest(version: string): Promise<void> {
  const files = [];
  for (const v of VARIANTS) {
    const path = join(OUT, v.file);
    if (!existsSync(path)) continue;
    const sources = SOURCES.filter((s) => v.from.includes(s.id));
    files.push({
      file: `media/${v.file}`,
      sources: sources.map((s) => (v.clipSec ? `${s.title}, first ${v.clipSec} s` : s.title)),
      licence: sources[0]?.licence,
      attribution: sources.map((s) => s.attribution),
      changes: `${v.clipSec ? `First ${v.clipSec} s only; ` : 'The films back to back; '}${v.video ? 'scaled and letterboxed to 1280×720 at 24 fps, ' : 'audio only, '}sound downmixed to stereo at 48 kHz, re-encoded`,
      container: v.container,
      video: v.video,
      audio: v.audio,
      durationSec: durationSec(path),
      size: statSync(path).size,
      sha256: await sha256(path),
      why: v.why,
      encode: v.args.join(' '),
    });
  }
  const manifest = {
    note: 'Generated by `mise run media` (tools/media.ts); the encode settings are in tools/media-recipes.ts.',
    ffmpeg: version,
    default: DEFAULT_SRC,
    normalise: { picture: PICTURE, sound: SOUND },
    encodeFlags: CLEAN.join(' '),
    sources: SOURCES.map(({ id, title, url, sha256: hash, size, licence, attribution }) => ({
      id,
      title,
      url,
      sha256: hash,
      size,
      licence,
      attribution,
    })),
    files,
  };
  // Another ffmpeg build may encode differently: say which files no longer match the committed manifest.
  const before: { file: string; sha256: string }[] = existsSync(MANIFEST)
    ? JSON.parse(readFileSync(MANIFEST, 'utf8')).files
    : [];
  for (const f of files) {
    const old = before.find((b) => b.file === f.file);
    if (old && old.sha256 !== f.sha256) console.warn(`${f.file}: differs from the committed manifest (${version})`);
  }
  mkdirSync('media', { recursive: true });
  writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
  console.table(files.map((f) => ({ file: f.file, sec: f.durationSec, MB: (f.size / 1e6).toFixed(1) })));
}

const version = ffmpegVersion();
const only = opt.only ?? (opt.check ? 'clip-h264-aac-frag.mp4' : undefined);
const wanted = VARIANTS.filter((v) => only === undefined || v.file === only);
if (wanted.length === 0) throw new Error(`no variant named ${only}`);
const paths = new Map<string, string>();
for (const s of SOURCES) if (wanted.some((v) => v.from.includes(s.id))) paths.set(s.id, await film(s));
if (opt.check) {
  console.log(version);
  for (const v of wanted) await check(v, paths);
} else {
  mkdirSync(OUT, { recursive: true });
  for (const v of wanted) if (opt.force || !existsSync(join(OUT, v.file))) encode(v, paths, OUT);
  await writeManifest(version);
}
