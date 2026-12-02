// The file server's request log: real fileRoutes over a real file on disk, one event per video request.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type LabEvent, parseEvent } from '../ui/events.ts';
import { eventRoutes } from './events.ts';
import { fileRoutes } from './files.ts';
import { testOf } from './request-log.ts';

const root = `${mkdtempSync(join(tmpdir(), 'lab-files-'))}/`;
writeFileSync(join(root, 'film.mkv'), new Uint8Array(300_000));
writeFileSync(join(root, 'page.html'), '<p>hi</p>');

function server(delayMs = 0) {
  const events: LabEvent[] = [];
  const app = fileRoutes(root, { delayMs, jitterMs: 0, slowPct: 0, bwKbps: 0 }, (e) => events.push(e));
  return { app, events };
}

describe('request log', () => {
  it('records one event per video request, with its test, range, timings and bytes', async () => {
    const { app, events } = server(20);
    const res = await app.request('/film.mkv?r=t1-abc', { headers: { range: 'bytes=1000-1999' } });
    expect((await res.arrayBuffer()).byteLength).toBe(1000);
    expect(events).toHaveLength(1);
    const e = events[0];
    expect(e).toMatchObject({ type: 'request', id: 1, test: 't1-abc', path: '/film.mkv', range: 'bytes=1000-1999' });
    expect(e).toMatchObject({ status: 206, end: 'ok', bytes: 1000 });
    if (e?.type !== 'request') throw new Error('not a request event');
    expect(e.delayedMs).toBeGreaterThanOrEqual(15);
    expect(e.firstByteMs).toBeGreaterThanOrEqual(e.delayedMs);
    expect(e.endMs).toBeGreaterThanOrEqual(e.firstByteMs ?? 0);
    // It is a valid event as stored.
    expect(parseEvent(e).ok).toBe(true);
  });

  it('marks a response the page dropped part way as aborted, with the bytes sent so far', async () => {
    const { app, events } = server();
    const res = await app.request('/film.mkv');
    const reader = res.body?.getReader();
    await reader?.read();
    await reader?.cancel();
    expect(events[0]).toMatchObject({ end: 'aborted', status: 200, range: null });
    if (events[0]?.type !== 'request') throw new Error('not a request event');
    expect(events[0].bytes).toBeGreaterThan(0);
    expect(events[0].bytes).toBeLessThan(300_000);
  });

  it('counts a body cancelled after its last byte as complete (RangeSource cancels once it has every byte)', async () => {
    const { app, events } = server();
    const res = await app.request('/film.mkv', { headers: { range: 'bytes=0-99' } });
    const reader = res.body?.getReader();
    expect((await reader?.read())?.value?.byteLength).toBe(100);
    await reader?.cancel();
    expect(events[0]).toMatchObject({ end: 'ok', bytes: 100 });
  });

  it('logs bodiless answers and leaves other files out', async () => {
    const { app, events } = server();
    await app.request('/film.mkv', { method: 'HEAD' });
    await app.request('/film.mkv', { headers: { range: 'bytes=999999-' } });
    await app.request('/page.html?r=t1');
    expect(events.map((e) => e.type === 'request' && [e.id, e.status, e.bytes])).toEqual([
      [1, 200, 0],
      [2, 416, 0],
    ]);
  });
});

describe('testOf', () => {
  it('takes ?r from the request, else from the Referer, and only plain ids', () => {
    expect(testOf('http://lab/film.mkv?r=t2-ff', 'http://lab/sws/index.html?r=t1')).toBe('t2-ff');
    expect(testOf('http://lab/film.mkv', 'http://lab/sws/index.html?seg=2&r=t1-aa')).toBe('t1-aa');
    expect(testOf('http://lab/film.mkv', 'http://lab/sws/sw.js')).toBeUndefined();
    expect(testOf('http://lab/film.mkv?r=../x', undefined)).toBeUndefined();
  });
});

describe('POST /events', () => {
  it('refuses request events: only the server writes them', async () => {
    const { app } = eventRoutes(join(root, 'events.jsonl'));
    const body = JSON.stringify({
      type: 'request',
      id: 1,
      path: '/film.mkv',
      range: null,
      status: 200,
      arrived: 0,
      delayedMs: 0,
      firstByteMs: null,
      endMs: 0,
      end: 'ok',
      bytes: 0,
    });
    const res = await app.request('/events', { method: 'POST', body, headers: { 'content-type': 'application/json' } });
    expect([res.status, await res.text()]).toEqual([400, 'request events come from the server\n']);
  });
});
