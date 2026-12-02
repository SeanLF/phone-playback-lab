// Runs the HLS Service Worker (spikes/sw-hls/sw.ts) unmodified in Node: a stand-in for its global scope takes its
// fetch listener, and its network is a local file served with Range support. Requests then go in as they would from
// Safari (playlist, init.mp4, seg-N.m4s) and the responses come back as bytes. Nothing runs on the phone or the Mac.
import { open } from 'node:fs/promises';

type Listener = (e: FetchEventLike) => void;
interface FetchEventLike {
  request: Request;
  respondWith(r: Promise<Response> | Response): void;
  waitUntil(p: Promise<unknown>): void;
}

const PIECE = 256 << 10;
const listeners: Listener[] = [];
let served: { path: string; ranges: string[] } | null = null;
const log: string[] = [];

// The Service Worker's view of the Mac: `/log` takes its log lines, anything else is the served file.
async function network(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('/log')) {
    log.push(String(init?.body ?? ''));
    return new Response(null, { status: 204 });
  }
  if (!served) throw new Error(`no file served for ${url}`);
  const range = new Headers(init?.headers).get('range') ?? '';
  served.ranges.push(range);
  const m = /^bytes=(\d+)-(\d*)$/.exec(range);
  if (!m) return new Response('range required', { status: 416 });
  const fh = await open(served.path, 'r');
  const size = (await fh.stat()).size;
  const from = Number(m[1]);
  const to = Math.min(m[2] ? Number(m[2]) : size - 1, size - 1);
  let at = from;
  let closing: Promise<void> | null = null;
  const close = () => (closing ??= fh.close());
  // In pieces, as a network delivers them: RangeSource serves reads from a response still arriving.
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      if (init?.signal?.aborted || at > to) {
        await close();
        return init?.signal?.aborted ? c.error(new DOMException('aborted', 'AbortError')) : c.close();
      }
      const piece = new Uint8Array(Math.min(PIECE, to - at + 1));
      await fh.read(piece, 0, piece.length, at);
      at += piece.length;
      c.enqueue(piece);
    },
    cancel: close,
  });
  return new Response(body, { status: 206, headers: { 'Content-Range': `bytes ${from}-${to}/${size}` } });
}

const SW = new URL('../spikes/sw-hls/sw.ts', import.meta.url).href;
let loaded: Promise<unknown> | null = null;

/** Loads sw.ts once into a stand-in global scope. */
function load(): Promise<unknown> {
  Object.assign(globalThis, {
    self: globalThis,
    fetch: network,
    addEventListener: (type: string, fn: Listener) => {
      if (type === 'fetch') listeners.push(fn);
    },
    skipWaiting: () => Promise.resolve(),
    clients: { claim: () => Promise.resolve() },
  });
  // By URL, so the Node type check doesn't take in the Service Worker's sources (spikes/tsconfig.json checks them).
  loaded ??= import(SW);
  return loaded;
}

/** One request through the Service Worker's fetch listener, as Safari would send it. */
async function ask(url: string): Promise<Response> {
  await load();
  let answer: Promise<Response> | Response | null = null;
  const e: FetchEventLike = {
    request: new Request(new URL(url, 'http://lab/')),
    respondWith: (r) => {
      answer = r;
    },
    waitUntil: () => {},
  };
  for (const fn of listeners) fn(e);
  if (!answer) throw new Error(`the Service Worker did not answer ${url}`);
  const res: Response = await answer;
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status} ${await res.text()}`);
  return res;
}

const bytes = async (url: string) => new Uint8Array(await (await ask(url)).arrayBuffer());

export interface Played {
  playlist: string;
  init: Uint8Array;
  /** Each segment's bytes, in playlist order. */
  segments: Uint8Array[];
  /** Range headers the Service Worker sent for the file. */
  ranges: string[];
  /** Its log lines. */
  log: string[];
}

/**
 * Plays `path` through the Service Worker with playlist query `query` (as a test page would, `fresh` included, so
 * the session starts cold): the playlist, then init.mp4 and every segment in order, or `order` if given. A group
 * in `order` is asked for at once, as Safari does at startup; 'init' stands for init.mp4. Segments come back in
 * the order they were asked for.
 */
export async function play(
  path: string,
  segSec: number,
  query: string,
  order?: (number | 'init' | (number | 'init')[])[],
): Promise<Played> {
  served = { path, ranges: [] };
  log.length = 0;
  const base = `/sws/v/${segSec}/media/${encodeURIComponent('file.mkv')}`;
  const sep = query ? `${query}&` : '';
  const playlist = await (await ask(`${base}/index.m3u8?${sep}fresh=${Date.now()}`)).text();
  const count = playlist.split('\n').filter((l) => l.startsWith('seg-')).length;
  let init: Uint8Array | null = null;
  const segments: Uint8Array[] = [];
  for (const step of order ?? ['init', ...Array.from({ length: count }, (_, i) => i)]) {
    const group = Array.isArray(step) ? step : [step];
    const got = await Promise.all(group.map((n) => bytes(`${base}/${n === 'init' ? 'init.mp4' : `seg-${n}.m4s`}`)));
    for (const [i, n] of group.entries()) {
      if (n === 'init') init = got[i] as Uint8Array;
      else segments.push(got[i] as Uint8Array);
    }
  }
  return { playlist, init: init ?? (await bytes(`${base}/init.mp4`)), segments, ranges: served.ranges, log: [...log] };
}
