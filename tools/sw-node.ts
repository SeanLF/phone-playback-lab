// Runs the HLS Service Worker (spikes/sw-hls/sw.ts) unmodified in Node: a stand-in for its global scope takes its
// fetch listener, and its network is a local file served with Range support. Requests then go in as they would from
// Safari (playlist, init.mp4, seg-N.m4s) and the responses come back as bytes. Nothing runs on the phone or the Mac.
// A latency can be set per request, so a test can count the round trips a startup waits on (startup.test.ts).
import { open } from 'node:fs/promises';

type Listener = (e: FetchEventLike) => void;
interface FetchEventLike {
  request: Request;
  respondWith(r: Promise<Response> | Response): void;
  waitUntil(p: Promise<unknown>): void;
}

const PIECE = 256 << 10;
const listeners: Listener[] = [];
let served: {
  path: string;
  ranges: string[];
  requests: Fetched[];
  latencyMs: number;
  t0: number;
  gate?: (request: Fetched, signal: AbortSignal | null | undefined) => Promise<void>;
} | null = null;
const log: string[] = [];

// The Service Worker's view of the Mac: `/log` takes its log lines, anything else is the served file.
async function network(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('/log')) {
    log.push(String(init?.body ?? ''));
    return new Response(null, { status: 204 });
  }
  if (!served) throw new Error(`no file served for ${url}`);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const range = headers.get('range') ?? '';
  const now = () => performance.now() - (served?.t0 ?? 0);
  served.ranges.push(range);
  const m = /^bytes=(\d+)-(\d*)$/.exec(range);
  const suffix = /^bytes=-(\d+)$/.exec(range);
  if (!m && !suffix) return new Response('range required', { status: 416 });
  const fetched: Fetched = { range, start: now(), firstByte: Number.NaN, end: Number.NaN, bytes: 0 };
  served.requests.push(fetched);
  await served.gate?.(fetched, signal);
  signal?.throwIfAborted();
  if (served.latencyMs > 0) await new Promise((r) => setTimeout(r, served?.latencyMs));
  fetched.firstByte = now();
  const fh = await open(served.path, 'r');
  const size = (await fh.stat()).size;
  const from = m ? Number(m[1]) : Math.max(0, size - Number(suffix?.[1]));
  const to = Math.min(m?.[2] ? Number(m[2]) : size - 1, size - 1);
  let at = from;
  let closing: Promise<void> | null = null;
  const close = () => {
    if (Number.isNaN(fetched.end)) fetched.end = now();
    closing ??= fh.close();
    return closing;
  };
  // In pieces, as a network delivers them: RangeSource serves reads from a response still arriving.
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      if (signal?.aborted || at > to) {
        await close();
        return signal?.aborted ? c.error(new DOMException('aborted', 'AbortError')) : c.close();
      }
      const piece = new Uint8Array(Math.min(PIECE, to - at + 1));
      await fh.read(piece, 0, piece.length, at);
      at += piece.length;
      fetched.bytes += piece.length;
      c.enqueue(piece);
    },
    cancel: close,
  });
  return new Response(body, { status: 206, headers: { 'Content-Range': `bytes ${from}-${to}/${size}` } });
}

const SW = new URL('../spikes/sw-hls/sw.ts', import.meta.url).href;
let loaded: Promise<unknown> | null = null;

/**
 * Loads sw.ts once into a stand-in global scope. Once: sw.ts wraps the global fetch to log its byte-range requests
 * (tap.ts), and setting it again would undo that.
 */
function load(): Promise<unknown> {
  loaded ??= (() => {
    Object.assign(globalThis, {
      self: globalThis,
      fetch: network,
      addEventListener: (type: string, fn: Listener) => {
        if (type === 'fetch') listeners.push(fn);
      },
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => Promise.resolve() },
      location: new URL('http://lab/sws/sw.js'),
    });
    // By URL, so the Node type check doesn't take in the Service Worker's sources (spikes/tsconfig.json checks them).
    return import(SW);
  })();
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

/** A single file behind the real worker, with optional gates before each network response. */
export function startFile(path: string, gate?: NonNullable<typeof served>['gate']) {
  served = { path, ranges: [], requests: [], latencyMs: 0, t0: performance.now(), ...(gate ? { gate } : {}) };
  log.length = 0;
  return { ask, requests: served.requests, log };
}

/**
 * One request the Service Worker sent for the file: its Range header, when it was sent, answered and ended (ms after
 * the playlist was asked for), and the bytes it delivered.
 */
interface Fetched {
  range: string;
  start: number;
  firstByte: number;
  end: number;
  bytes: number;
}

export interface Played {
  playlist: string;
  init: Uint8Array;
  /** Each segment's bytes, in playlist order. */
  segments: Uint8Array[];
  /** Range headers the Service Worker sent for the file. */
  ranges: string[];
  /** Those requests, timed. */
  requests: Fetched[];
  /** When each answer was complete (ms after the playlist was asked for), by name: index.m3u8, init.mp4, seg-N.m4s. */
  answered: Map<string, number>;
  /** Its log lines. */
  log: string[];
}

/**
 * Plays `path` through the Service Worker with playlist query `query` (as a test page would, `fresh` included, so
 * the session starts cold): the playlist, then init.mp4 and every segment in order, or `order` if given. A group
 * in `order` is asked for at once, as Safari does at startup; 'init' stands for init.mp4. Segments come back in
 * the order they were asked for. `latencyMs` delays each file request's first byte.
 */
export async function play(
  path: string,
  segSec: number,
  query: string,
  order?: (number | 'init' | (number | 'init')[])[],
  latencyMs = 0,
): Promise<Played> {
  served = { path, ranges: [], requests: [], latencyMs, t0: performance.now() };
  const t0 = served.t0;
  const answered = new Map<string, number>();
  log.length = 0;
  const base = `/sws/v/${segSec}/media/${encodeURIComponent('file.mkv')}`;
  const sep = query ? `${query}&` : '';
  const timed = async (name: string, read: Promise<Uint8Array>) => {
    const got = await read;
    answered.set(name, performance.now() - t0);
    return got;
  };
  const playlist = new TextDecoder().decode(
    await timed('index.m3u8', bytes(`${base}/index.m3u8?${sep}fresh=${Date.now()}`)),
  );
  const count = playlist.split('\n').filter((l) => l.startsWith('seg-')).length;
  const children = playlist.match(/(?:init\.mp4|seg-\d+\.m4s)\?[^"\s]+/g) ?? [];
  const child = (name: string) => {
    const href = children.find((href) => href.startsWith(`${name}?`));
    if (!href) throw new Error(`playlist has no ${name} URL`);
    return `${base}/${href}`;
  };
  let init: Uint8Array | null = null;
  const segments: Uint8Array[] = [];
  for (const step of order ?? ['init', ...Array.from({ length: count }, (_, i) => i)]) {
    const group = Array.isArray(step) ? step : [step];
    const names = group.map((n) => (n === 'init' ? 'init.mp4' : `seg-${n}.m4s`));
    const got = await Promise.all(names.map((name) => timed(name, bytes(child(name)))));
    for (const [i, n] of group.entries()) {
      if (n === 'init') init = got[i] as Uint8Array;
      else segments.push(got[i] as Uint8Array);
    }
  }
  init ??= await bytes(child('init.mp4'));
  return { playlist, init, segments, ranges: served.ranges, requests: served.requests, answered, log: [...log] };
}
