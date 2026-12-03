import { afterEach, describe, expect, it, vi } from 'vitest';
import { EarlySource } from './early.ts';

const MIB = 1 << 20;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup(size: number, suffix: (signal: AbortSignal | null | undefined) => Promise<Response>) {
  const signals: (AbortSignal | null | undefined)[] = [];
  const ranges: string[] = [];
  const controller = new AbortController();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const range = new Headers(init?.headers).get('Range') ?? '';
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    signals.push(signal);
    ranges.push(range);
    if (range.startsWith('bytes=-')) return suffix(signal);
    const [, a, b] = /bytes=(\d+)-(\d+)/.exec(range) ?? [];
    const start = Number(a),
      end = Math.min(Number(b), size - 1);
    return new Response(new Uint8Array(end - start + 1).fill(7), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${size}` },
    });
  });
  const source = new EarlySource(
    'http://lab/media/file.mkv',
    {
      tail: MIB,
      ahead: MIB,
      signal: controller.signal,
      tag: () => {},
    },
    64 << 10,
  );
  return { source, controller, signals, ranges };
}

describe('speculative startup reads', () => {
  it('serves a small file from its header while the suffix stays gated', async () => {
    const { source, controller, signals } = setup(128, () => new Promise(() => {}));
    await source._retrieveSize();
    expect((await source._read(0, 8)).bytes[0]).toBe(7);
    expect(signals.every((s) => s && !s.aborted)).toBe(true);
    controller.abort();
    expect(signals.every((s) => s?.aborted)).toBe(true);
  }, 1000);

  it('bounds a gated suffix wait and falls back to RangeSource', async () => {
    vi.useFakeTimers();
    const { source, ranges, signals } = setup(8 * MIB, () => new Promise(() => {}));
    await source._retrieveSize();
    const read = source._read(8 * MIB - 4, 8 * MIB);
    await vi.advanceTimersByTimeAsync(500);
    expect((await read).bytes[0]).toBe(7);
    expect(signals[0]?.aborted).toBe(true);
    // A timed-out suffix must not add another deadline to every later cached read.
    expect((await source._read(8 * MIB - 4, 8 * MIB)).bytes[0]).toBe(7);
    expect(ranges.at(-1)).toBe(`bytes=${8 * MIB - (64 << 10)}-${8 * MIB - 1}`);
  });

  it.each([
    ['different total', `bytes ${7 * MIB}-${8 * MIB - 1}/${9 * MIB}`, MIB],
    ['past total', `bytes ${7 * MIB}-${8 * MIB}/${8 * MIB}`, MIB + 1],
    ['not the requested suffix', `bytes ${7 * MIB + 1}-${8 * MIB - 1}/${8 * MIB}`, MIB - 1],
    ['short body', `bytes ${7 * MIB}-${8 * MIB - 1}/${8 * MIB}`, 4],
  ])('drops a suffix with %s', async (_, contentRange, length) => {
    const { source, ranges } = setup(
      8 * MIB,
      async () =>
        new Response(new Uint8Array(length).fill(99), {
          status: 206,
          headers: { 'Content-Range': contentRange },
        }),
    );
    await source._retrieveSize();
    expect((await source._read(8 * MIB - 4, 8 * MIB)).bytes[0]).toBe(7);
    expect(ranges).toHaveLength(4); // suffix, header, pre0, fallback
  });

  it('uses the returned suffix offset and leaves out-of-suffix reads to RangeSource', async () => {
    const { source, ranges } = setup(
      8 * MIB,
      async () =>
        new Response(new Uint8Array(MIB).fill(99), {
          status: 206,
          headers: { 'Content-Range': `bytes ${7 * MIB}-${8 * MIB - 1}/${8 * MIB}` },
        }),
    );
    await source._retrieveSize();
    const tail = await source._read(8 * MIB - 4, 8 * MIB);
    expect(tail.offset).toBe(7 * MIB);
    expect(tail.bytes[0]).toBe(99);
    expect((await source._read(3 * MIB, 3 * MIB + 4)).bytes[0]).toBe(7);
    expect(ranges.at(-1)).toBe(`bytes=${3 * MIB}-${4 * MIB - 1}`);
  });

  it('passes the lifetime to suffix, header and pre0, and refuses reads after abort', async () => {
    const { source, controller, signals } = setup(8 * MIB, async () => new Response(null, { status: 503 }));
    await source._retrieveSize();
    expect(signals).toHaveLength(3);
    controller.abort();
    expect(signals.every((s) => s?.aborted)).toBe(true);
    await expect(source._read(0, 4)).rejects.toMatchObject({ name: 'AbortError' });
  });
});
