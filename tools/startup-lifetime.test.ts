import { existsSync } from 'node:fs';
import { setImmediate as tick } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startFile } from './sw-node.ts';

const FILE = process.env['DIFF_FILE'] ?? 'www/media/long-h264-eac3.mkv';
const BASE = '/sws/v/2/media/file.mkv/';
const MIB = 1 << 20;
function deferred<T>() {
  let resolve = (_: T) => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const held = (signal: AbortSignal | null | undefined) =>
  new Promise<void>((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
afterEach(() => vi.useRealTimers());

describe.skipIf(!existsSync(FILE))('startup lifetime and recovery', () => {
  it('fresh aborts the opening play and its suffix before the 500 ms bound', async () => {
    vi.useFakeTimers();
    const suffix = deferred<AbortSignal | null | undefined>();
    const header = deferred<void>();
    let headers = 0;
    const driver = startFile(FILE, async (r, signal) => {
      if (r.range.startsWith('bytes=-')) {
        suffix.resolve(signal);
        return held(signal);
      }
      if (r.range.startsWith('bytes=0-') && ++headers === 1) {
        header.resolve();
        return held(signal);
      }
    });
    const first = driver.ask(`${BASE}index.m3u8?fresh=1&index=early`).catch((e: Error) => e);
    const signal = await suffix.promise;
    await header.promise;
    await driver.ask(`${BASE}index.m3u8?fresh=2&exact=1&tail=exact`);
    // No fake time has advanced. A suffix-only deadline cannot satisfy this assertion.
    expect(signal?.aborted).toBe(true);
    expect(await first).toMatchObject({ message: expect.stringContaining('HTTP 499') });
  });

  it('opens through RangeSource while the suffix remains held beyond its read bound', async () => {
    vi.useFakeTimers();
    const header = deferred<void>();
    const headerSent = deferred<void>();
    let suffix: AbortSignal | null | undefined;
    const driver = startFile(FILE, async (r, signal) => {
      if (r.range.startsWith('bytes=-')) {
        suffix = signal;
        return held(signal);
      }
      if (r.range.startsWith('bytes=0-')) {
        headerSent.resolve();
        return header.promise;
      }
    });
    let done = false;
    const opening = driver.ask(`${BASE}index.m3u8?fresh=1&index=early&exact=1&tail=exact`).then((r) => {
      done = true;
      return r;
    });
    await headerSent.promise;
    header.resolve();
    // fs and stream work yield on real I/O; fake time alone releases read deadlines.
    for (let n = 0; !done && n < 2000; n++) {
      await tick();
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(done).toBe(true);
    expect(await (await opening).text()).toContain('#EXTM3U');
    expect(suffix?.aborted).toBe(false);
    expect(
      driver.requests.filter((r) => !r.range.startsWith('bytes=0-') && !r.range.startsWith('bytes=-')).length,
    ).toBeGreaterThan(0);
    // Dispose this play and the still-held suffix without touching any server or phone.
    await driver.ask(`${BASE}index.m3u8?fresh=2&exact=1&tail=exact`);
    expect(suffix?.aborted).toBe(true);
  });

  it('reopens an evicted segment with every original option from its URL and logs recovery', async () => {
    const driver = startFile(FILE);
    const options = 'ahead=2&exact=1&stream=1&tail=exact&index=early&pre0=1&r=original&bw=2';
    const master = await (await driver.ask(`${BASE}master.m3u8?fresh=1&${options}`)).text();
    const mediaUrl = master.split('\n').find((s) => s.startsWith('index.m3u8?')) as string;
    const playlist = await (await driver.ask(BASE + mediaUrl)).text();
    const segmentUrl = playlist.split('\n').find((s) => s.startsWith('seg-1.m4s?')) as string;
    const initUrl = /URI="([^"]+)"/.exec(playlist)?.[1] as string;
    const expected = Object.fromEntries(new URLSearchParams(options));
    for (const child of [mediaUrl, initUrl, segmentUrl]) {
      const q = new URL(child, 'http://lab/').searchParams;
      expect(q.get('play')).toBeTruthy();
      expect(q.has('fresh')).toBe(false);
      for (const [key, value] of Object.entries(expected)) expect(q.get(key), key).toBe(value);
    }
    const id = new URL(segmentUrl, 'http://lab/').searchParams.get('play');
    await driver.ask(`${BASE}index.m3u8?fresh=2&exact=1&tail=exact&r=replacement`);
    const before = driver.requests.length;
    const bytes = await (await driver.ask(BASE + segmentUrl)).arrayBuffer();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(driver.requests.slice(before).some((r) => r.range === `bytes=-${MIB}`)).toBe(true);
    expect(driver.log.some((s) => s.includes(`reopened play=${id} test=original for seg-1.m4s`))).toBe(true);
    expect(driver.log.filter((s) => s.includes('open media/')).at(-1)).toContain(
      'ahead=2 exact=1 stream=1 index=early pre0=1',
    );
    expect(driver.log.some((s) => s.includes('req seg-1.m4s test=original'))).toBe(true);
  });
});
