// The results bank: each round as results/<date>-<round>/{events.jsonl.gz, meta.json}, committed in git
// next to the code that produced it (server/bank-pages.ts derives the /results/ page from them). The repo
// is public, so a round is banked only if every media file it played is listed in media/manifest.json
// (the CC test media) and its events name no host, home path or browser user agent.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import * as v from 'valibot';
import { pageArm, pageLabel } from '../ui/arms.ts';
import { readStored, type Stored } from '../ui/events.ts';
import { type LinkKind, Meta } from '../ui/results-data.ts';
import { DEFAULT_SRC } from '../ui/test-media.ts';
import type { Link } from './files.ts';

export interface BankPaths {
  // results/, the served pages (www/, where the media files are) and media/manifest.json.
  results: string;
  www: string;
  manifest: string;
}

// A finished round, as the runner (or tools/results-import.ts) hands it over.
export interface Recorded {
  name: string;
  label: string;
  events: Stored[];
  link: LinkKind;
  sim: Link | null;
  path?: Meta['path'];
  commit: string | null;
  device: Meta['device'];
}

export type Banked = { ok: true; id: string } | { ok: false; why: string };

// Every round before this ran on an earlier private file (docs/decisions.md, 2026-12-02): none is banked.
export const PRIVATE_FILE_UNTIL = '2026-12-02T21:00:00.000Z';

// What must never reach the public repo: a Tailscale or other host name, a home path, a user agent.
// A whole private or Tailscale address, all four parts (10/8, 172.16/12, 192.168/16, 100.64/10) or a .local name is a host too.
const PRIVATE = [
  /[\w-]+\.ts\.net/i,
  /[\w-]+\.local\b/i,
  /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b/,
  /\/Users\/|\/home\/|\/private\/tmp\//,
  /Mozilla\/|AppleWebKit\//,
];
// What in this text must not be published (a pattern's source), or null.
export const privateIn = (text: string): string | null => PRIVATE.find((re) => re.test(text))?.source ?? null;

// The media files a round played: each page's src= (else the default file) and each requested path.
export function mediaOf(events: Stored[]): string[] {
  const files = new Set<string>();
  for (const e of events) {
    if (e.type === 'plan')
      for (const t of e.tests) files.add(new URL(t.page, 'http://lab/').searchParams.get('src') ?? DEFAULT_SRC);
    if (e.type === 'request') files.add(e.path.replace(/^\//, ''));
  }
  return [...files].sort();
}

// SHA-256 of a file's bytes, once per file version (path, size, modification time).
const hashes = new Map<string, string>();
async function sha256(path: string): Promise<string> {
  const s = statSync(path);
  const key = `${path}\n${s.size}\n${s.mtimeMs}`;
  const known = hashes.get(key);
  if (known) return known;
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  const hex = h.digest('hex');
  hashes.set(key, hex);
  return hex;
}

const manifestFiles = (path: string): Map<string, string> => {
  if (!existsSync(path)) return new Map();
  const m = JSON.parse(readFileSync(path, 'utf8')) as { files?: { file: string; sha256: string }[] };
  return new Map((m.files ?? []).map((f) => [f.file, f.sha256]));
};

async function mediaMeta(p: BankPaths, files: string[]): Promise<Meta['media'] | string> {
  const listed = manifestFiles(p.manifest);
  const media: Meta['media'] = [];
  for (const file of files) {
    const expected = listed.get(file);
    if (!expected) return `${file} is not a test file from media/manifest.json.`;
    const path = join(p.www, file);
    if (!existsSync(path)) return `${file} is missing from www/: run \`mise run media\`.`;
    const sha = await sha256(path);
    media.push({ file, sha256: sha, matchesManifest: sha === expected });
  }
  return media;
}

const variantsOf = (events: Stored[]): Meta['variants'] => {
  const pages = [...new Set(events.flatMap((e) => (e.type === 'plan' ? e.tests.map((t) => t.page) : [])))];
  return pages.map((page) => ({ page, arm: pageArm(page), label: pageLabel(page) }));
};

const jsonl = (events: Stored[]) => `${events.map((e) => JSON.stringify(e)).join('\n')}\n`;

// The round's directory name: its start date and name, with -2, -3… if that is taken.
function freeId(results: string, date: string, name: string): string {
  const taken = existsSync(results) ? new Set(readdirSync(results)) : new Set<string>();
  const base = `${date}-${name}`;
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

// Writes the round into the bank, or says why it can't be banked. Throws only when the disk refuses.
export async function bankRound(p: BankPaths, r: Recorded): Promise<Banked> {
  const started = r.events[0]?.at;
  if (!started || r.events[0]?.type !== 'plan') return { ok: false, why: 'The round recorded no plan.' };
  const text = jsonl(r.events);
  const leak = privateIn(text);
  if (leak) return { ok: false, why: `Its events name something private (${leak}).` };
  const media = await mediaMeta(p, mediaOf(r.events));
  if (typeof media === 'string') return { ok: false, why: media };
  const meta = v.parse(Meta, {
    round: r.name,
    label: r.label,
    started,
    link: r.link,
    sim: r.link === 'sim' ? r.sim : null,
    ...(r.path && { path: r.path }),
    variants: variantsOf(r.events),
    commit: r.commit,
    device: r.device,
    media,
  } satisfies Meta);
  const id = freeId(p.results, started.slice(0, 10), r.name);
  const dir = join(p.results, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'events.jsonl.gz'), gzipSync(text, { level: 9 }));
  writeFileSync(join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  return { ok: true, id };
}

export interface BankEntry {
  id: string;
  meta: Meta;
  events: Stored[];
}

// Every banked round, each meta.json checked against the schema (a bad one throws, naming its round).
export function readBank(results: string): BankEntry[] {
  if (!existsSync(results)) return [];
  return readdirSync(results, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map(({ name: id }) => {
      const dir = join(results, id);
      const parsed = v.safeParse(Meta, JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')));
      if (!parsed.success)
        throw new Error(`results/${id}/meta.json: ${v.getDotPath(parsed.issues[0]) ?? ''} ${parsed.issues[0].message}`);
      const events = readStored(gunzipSync(readFileSync(join(dir, 'events.jsonl.gz'))).toString('utf8'));
      return { id, meta: parsed.output, events };
    });
}
