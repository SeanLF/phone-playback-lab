// The file server: what a download client or file share on the Mac would do, serve bytes with Range support.
// Media files (video and audio) go through the bad link, if one is set (see Link), and each media request is
// logged as one 'request' event (server/request-log.ts).
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { Hono } from 'hono';
import { combineRanges, parse as parseRange, type Range } from 'range-parser';
import type { LabEvent } from '../ui/events.ts';
import { type Timer, timeRequest } from './request-log.ts';

// A simulated bad link for video files: delayMs fixed wait per request, jitterMs random extra
// 0..J (so 300 and 150 give 300–450 ms, never less), slowPct % of requests held 2 s more, bwKbps
// throughput cap per response (0: none).
export interface Link {
  delayMs: number;
  jitterMs: number;
  slowPct: number;
  bwKbps: number;
}

const TYPES: Record<string, string> = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.m4s': 'video/iso.segment',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
  '.vtt': 'text/vtt',
  '.mkv': 'video/x-matroska',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mka': 'audio/x-matroska',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};
const isVideo = (path: string) => /\.(mkv|mp4|webm|mka|m4a|mp3)$/.test(path);

// Caps throughput by holding each chunk for its share of a second.
const throttle = (bytesPerSec: number) =>
  new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, ctl) {
      ctl.enqueue(chunk);
      await sleep((chunk.byteLength / bytesPerSec) * 1000);
    },
  });

// What to send for a Range header (RFC 9110 14): its one byte range (overlapping and adjacent ones merged, ranges
// past the end dropped); 'whole' for another unit, several ranges (no multipart/byteranges here) or an empty file;
// null (416) for a malformed header or one with no range inside the file.
function byteRange(size: number, header: string): Range | 'whole' | null {
  const { code, type, ranges } = parseRange(size, header);
  if ((type !== 'bytes' && type !== '') || size === 0) return 'whole';
  if (code & 1) return null;
  const [only, ...more] = combineRanges(ranges);
  if (!only) return null;
  return more.length === 0 ? only : 'whole';
}

// The file's bytes start..end, capped at kbps if set.
function bytes(path: string, start: number, end: number, kbps: number): ReadableStream<Uint8Array> {
  const body = Readable.toWeb(
    createReadStream(path, { start, end, highWaterMark: 64 * 1024 }),
  ) as ReadableStream<Uint8Array>;
  return kbps ? body.pipeThrough(throttle((kbps * 1000) / 8)) : body;
}

const wait = ({ delayMs, jitterMs, slowPct }: Link) =>
  sleep(delayMs + Math.random() * jitterMs + (Math.random() * 100 < slowPct ? 2000 : 0));

// The file a request path names, or the status to answer when there is none. A folder serves its
// index.html (/run/, /compare/).
function locate(root: string, reqPath: string): { path: string; size: number } | 400 | 403 | 404 {
  let rel: string;
  try {
    rel = normalize(decodeURIComponent(reqPath)).replace(/^\/+/, '') || 'index.html';
  } catch {
    return 400;
  }
  let path = join(root, rel);
  if (!path.startsWith(root)) return 403;
  try {
    if (statSync(path).isDirectory()) path = join(path, 'index.html');
    return { path, size: statSync(path).size };
  } catch {
    return 404;
  }
}

interface Answer {
  status: 200 | 206 | 416;
  head: Record<string, string>;
  body: ReadableStream<Uint8Array> | null;
  /** The body's length in bytes. */
  length: number;
}

// A found file's answer for a GET or HEAD with an optional Range header.
function answer(path: string, size: number, method: string, header: string | undefined, kbps: number): Answer {
  const head: Record<string, string> = {
    'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  let status: 200 | 206 = 200,
    start = 0,
    end = size - 1;
  const range = header ? byteRange(size, header) : 'whole';
  if (!range) return { status: 416, head: { 'Content-Range': `bytes */${size}` }, body: null, length: 0 };
  if (range !== 'whole') {
    ({ start, end } = range);
    status = 206;
    head['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  const length = end - start + 1;
  head['Content-Length'] = String(length);
  const body = method === 'HEAD' || size === 0 ? null : bytes(path, start, end, kbps);
  return { status, head, body, length };
}

// Paths that serve another file. The phone's remote also lives under /sws/, inside the Service Worker's scope,
// so that it can run a test without an iframe (ui/slots.ts): the same page, two addresses.
const ALIASES: Record<string, string> = { '/sws/remote.html': '/remote.html' };

// record: where video requests' events go (none: not logged).
export function fileRoutes(root: string, link: Link, record?: (e: LabEvent) => void): Hono {
  const app = new Hono();
  let requests = 0;
  app.on(['GET', 'HEAD'], '*', async (c) => {
    const found = locate(root, ALIASES[c.req.path] ?? c.req.path);
    if (typeof found === 'number') return c.body(null, found);
    const { path, size } = found;
    const video = isVideo(path);
    const range = c.req.header('range');
    let timer: Timer | null = null;
    if (video) {
      const req = { id: ++requests, url: c.req.url, path: c.req.path, range, referer: c.req.header('referer') };
      timer = record ? timeRequest(record, req, c.req.raw.signal) : null;
      await wait(link);
      timer?.delayed();
    }
    const { status, head, body, length } = answer(path, size, c.req.method, range, video ? link.bwKbps : 0);
    const out = timer ? timer.respond(status, body, length) : body;
    return out ? c.body(out, status, head) : c.body(null, status, head);
  });
  return app;
}
