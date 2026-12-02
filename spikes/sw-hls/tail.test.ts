// The byte ranges playsvideo's RangeSource asks for when a read lands near the file's end (where an MKV keeps its
// Cues), with and without tailMin (sw.ts's ?tail=exact). The network is a fake that serves a file from memory and
// records each Range header; everything else is the real RangeSource.
import { RangeSource } from '@psv/pipeline/range-source.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

const SIZE = 50 << 20;
const KiB = 1 << 10;

function fakeServer(): string[] {
  const ranges: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    const range = new Headers(init?.headers).get('range') ?? '';
    ranges.push(range);
    const [from, to] = range.replace('bytes=', '').split('-').map(Number) as [number, number];
    const end = Math.min(to, SIZE - 1);
    return new Response(new Uint8Array(end - from + 1), {
      status: 206,
      headers: { 'Content-Range': `bytes ${from}-${end}/${SIZE}` },
    });
  });
  return ranges;
}

// Opens a source (its first request learns the size) and reads [start, end), as the demuxer would.
async function readAt(source: RangeSource, start: number, end: number): Promise<void> {
  await source.getSizeOrNull();
  await source._read(start, end);
}

afterEach(() => vi.unstubAllGlobals());

describe('reads near the end of the file', () => {
  it('fetch the last 4 MiB by default', async () => {
    const ranges = fakeServer();
    await readAt(new RangeSource('/f.mkv'), SIZE - 300 * KiB, SIZE - 300 * KiB + 16);
    expect(ranges).toEqual([`bytes=0-${(1 << 20) - 1}`, `bytes=${SIZE - (4 << 20)}-${SIZE - 1}`]);
  });

  it('with tailMin, fetch from the missing byte to the end, in one request', async () => {
    const ranges = fakeServer();
    const source = new RangeSource('/f.mkv', undefined, 64 * KiB);
    await readAt(source, SIZE - 300 * KiB, SIZE - 300 * KiB + 16);
    // Later reads of the index (and the Tags after it) are served from that one fetch.
    await source._read(SIZE - 200 * KiB, SIZE - 100 * KiB);
    await source._read(SIZE - 16, SIZE);
    expect(ranges).toEqual([`bytes=0-${(1 << 20) - 1}`, `bytes=${SIZE - 300 * KiB}-${SIZE - 1}`]);
  });

  it('with tailMin, fetch at least tailMin bytes for a read in the very last bytes', async () => {
    const ranges = fakeServer();
    await readAt(new RangeSource('/f.mkv', undefined, 64 * KiB), SIZE - 16, SIZE);
    expect(ranges.at(-1)).toBe(`bytes=${SIZE - 64 * KiB}-${SIZE - 1}`);
  });

  it('leave reads before the last 4 MiB alone', async () => {
    const ranges = fakeServer();
    await readAt(new RangeSource('/f.mkv', undefined, 64 * KiB), 10 << 20, (10 << 20) + 16);
    expect(ranges.at(-1)).toBe(`bytes=${10 << 20}-${(11 << 20) - 1}`);
  });
});
