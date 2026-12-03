// What each startup option (issue #10) changes in the requests the Service Worker sends before Safari gets its
// first segments: how many round trips each segment waits on, and how many requests and bytes go out by then.
// Each file request waits LATENCY_MS for its first byte (sw-node.ts), as on the simulated bad link, and its bytes
// then come at once: so the counts show the request sequence, not a link's speed. Over the default test file, when
// `mise run media` has made it (or DIFF_FILE names another).
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type Fetched, type Played, play } from './sw-node.ts';

const FILE = process.env['DIFF_FILE'] ?? 'www/media/long-h264-eac3.mkv';
const LATENCY_MS = 200;
const BEST = 'exact=1&tail=exact';
const OPTIONS = {
  best: BEST,
  early: `${BEST}&index=early`,
  pre0: `${BEST}&pre0=1`,
  both: `${BEST}&index=early&pre0=1`,
};
// Safari asks for init.mp4 and segment 0 at once, then for each next segment once the last has arrived.
const ORDER: Parameters<typeof play>[3] = [['init', 0], 1, 2];

/**
 * Round trips each request waited on: 1 for a request sent before any answer, otherwise one more than the
 * deepest request whose answer had begun when it was sent.
 */
function depths(requests: Fetched[]): number[] {
  const out: number[] = [];
  for (const [i, r] of requests.entries())
    out[i] = 1 + Math.max(0, ...requests.map((q, k) => (k !== i && q.firstByte <= r.start ? (out[k] ?? 0) : 0)));
  return out;
}

interface Startup {
  /** Round trips before segment N was served, by N. */
  trips: number[];
  /** Requests sent and bytes asked for before segment 0 was served. */
  requests: number;
  bytes: number;
  ranges: string[];
}

function startup(p: Played): Startup {
  const reqs = [...p.requests].sort((a, b) => a.start - b.start);
  const d = depths(reqs);
  const tripsBefore = (at: number) => Math.max(0, ...reqs.map((r, i) => (r.firstByte <= at ? (d[i] ?? 0) : 0)));
  const at = (n: number) => p.answered.get(`seg-${n}.m4s`) ?? Number.NaN;
  const sent = reqs.filter((r) => r.start < at(0));
  return {
    trips: [0, 1, 2].map((n) => tripsBefore(at(n))),
    requests: sent.length,
    bytes: sent.reduce((n, r) => n + asked(r.range), 0),
    ranges: sent.map((r) => r.range),
  };
}

// Bytes a Range header asks for (a suffix range: its length).
const asked = (range: string) => {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(range) ?? [];
  return from === '' ? Number(to) : Number(to) - Number(from) + 1;
};

describe('round trips', () => {
  it('count each request after the answers it waited for', () => {
    const r = (start: number, firstByte: number): Fetched => ({
      range: '',
      start,
      firstByte,
      end: firstByte,
      bytes: 0,
    });
    // header and tail together; then two reads after the header; then one after those
    expect(depths([r(0, 200), r(0, 200), r(201, 400), r(205, 405), r(406, 600)])).toEqual([1, 1, 2, 2, 3]);
  });
});

describe.skipIf(!existsSync(FILE))('startup on the default test file', () => {
  it('index=early and pre0=1 take round trips out of startup', async () => {
    const got: Record<string, Startup> = {};
    for (const [name, q] of Object.entries(OPTIONS)) got[name] = startup(await play(FILE, 2, q, ORDER, LATENCY_MS));
    const rows = Object.entries(got).map(
      ([name, s]) =>
        `${name.padEnd(6)} trips to seg 0/1/2: ${s.trips.join('/')}  before seg 0: ${s.requests} requests, ` +
        `${(s.bytes / 1e6).toFixed(2)} MB (${s.ranges.join(', ')})`,
    );
    console.log(rows.join('\n'));
    const { best, early, pre0, both } = got as Record<keyof typeof OPTIONS, Startup>;
    // The index comes with the header: segment 0 no longer waits on the reads at the file's end.
    expect(early.trips[0]).toBeLessThan(best.trips[0] ?? 0);
    // Segment 0 lies inside the header's first MiB here, so pre0 gains on the segments after it.
    expect(pre0.trips[1]).toBeLessThan(best.trips[1] ?? 0);
    expect(both.trips[0]).toBe(early.trips[0]);
  }, 120_000);
});
