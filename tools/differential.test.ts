// Every Service Worker variant serves segments that play as the plain path's do; the plain path follows playsvideo's
// segment plan and carries the file's own packets, as ffmpeg reads and segments them. The Service Worker is
// spikes/sw-hls/sw.ts itself, run in Node over a local file (sw-node.ts).
// `mise run ci` runs this over a 30 s file encoded here like the default test file; `mise run differential` also
// runs it over the default test file itself (DIFF_FILE).
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ffmpegHls,
  ffprobeKeyframes,
  ffprobePackets,
  firstDifference,
  firstTrackDifference,
  initDifference,
  playlistPlan,
  playsvideoPlan,
  type Seg,
  segmentsOf,
  shortFile,
  track,
  trackOffset,
  variantQueries,
} from './differential.ts';
import { type Played, play } from './sw-node.ts';

const SEG_SEC = 2;
const LONG = 900_000;

// Options whose variants are known to play differently, and how; the test checks they still do, so a fix fails it
// until the entry is removed. Exact ranges end a segment's audio at the cluster before the next keyframe's and
// start the next one's at the keyframe, so audio timed just before a keyframe but stored after it is in neither.
const KNOWN: Record<string, RegExp> = { 'exact=1': /audio frames missing/ };
const knownFor = (q: string) => Object.entries(KNOWN).find(([k]) => q.split('&').includes(k))?.[1];

const variants = (await variantQueries()).filter(Boolean);
// The current best on the phone, and options that only change when bytes are fetched (#10): with them it must
// serve byte-identical media and init bytes, except init creation/modification timestamps.
const BEST = 'exact=1&tail=exact';
const TIMING_ONLY = ['index=early', 'pre0=1', 'index=early&pre0=1'];
// Verify recovery options before comparing the playlist structure; each arm deliberately carries its own options.
const canonicalPlaylist = (text: string, query: string) =>
  text.replaceAll(/(?:init\.mp4|seg-\d+\.m4s)\?[^"\s]+/g, (href) => {
    const [name, search] = href.split('?');
    const q = new URLSearchParams(search);
    expect(q.get('play')).toBeTruthy();
    q.delete('play');
    expect(Object.fromEntries(q)).toEqual(Object.fromEntries(new URLSearchParams(query)));
    return `${name}?play=PLAY`;
  });

let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'differential-'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const files: [string, () => Promise<string>][] = [['a short file', () => shortFile(dir)]];
const long = process.env['DIFF_FILE'];
if (long) files.push(['the default test file', async () => long]);

describe.each(files)('%s', (_, make) => {
  let file = '';
  let plain: Played;
  let want: Seg[];
  beforeAll(async () => {
    file = await make();
    plain = await play(file, SEG_SEC, '');
    want = segmentsOf(plain);
  }, LONG);

  it.each(variants)(
    '%s serves the plain path’s playlist, init segment and samples',
    async (q) => {
      const got = await play(file, SEG_SEC, q);
      expect(canonicalPlaylist(got.playlist, q)).toBe(canonicalPlaylist(plain.playlist, ''));
      expect(initDifference(plain.init, got.init)).toBeNull();
      const known = knownFor(q);
      const diff = firstDifference(want, segmentsOf(got));
      if (known) expect(diff, 'a known difference is gone: remove it from KNOWN').toMatch(known);
      else expect(diff).toBeNull();
    },
    LONG,
  );

  it.each(TIMING_ONLY)(
    '%s preserves playlist structure, init except timestamps, and byte-identical media',
    async (q) => {
      const best = await play(file, SEG_SEC, BEST);
      const got = await play(file, SEG_SEC, `${BEST}&${q}`);
      expect(canonicalPlaylist(got.playlist, `${BEST}&${q}`)).toBe(canonicalPlaylist(best.playlist, BEST));
      expect(initDifference(best.init, got.init)).toBeNull();
      expect(got.segments.length).toBe(best.segments.length);
      const differs = got.segments.findIndex((b, i) => !Buffer.from(b).equals(best.segments[i] as Uint8Array));
      expect(differs, 'the first segment whose bytes differ').toBe(-1);
    },
    LONG,
  );

  it(
    'plans segments as playsvideo’s player does, on the keyframes ffprobe finds',
    async () => {
      const psv = await playsvideoPlan(file, SEG_SEC);
      expect(playlistPlan(plain.playlist)).toEqual(psv.plan);
      expect(psv.keyframes).toEqual(await ffprobeKeyframes(file));
    },
    LONG,
  );

  it(
    'carries every packet of the file once, in order, at its time, as ffprobe reads it',
    async () => {
      // Each track may start up to one audio frame (32 ms) off the file's time: mediabunny shows an audio track
      // that starts a few ms before 0 from 0. Past that one shift, every time matches to the millisecond.
      for (const kind of ['video', 'audio'] as const) {
        const [ours, theirs] = [track(want, kind), await ffprobePackets(file, kind)];
        const shift = trackOffset(theirs, ours);
        expect(Math.abs(shift), kind).toBeLessThan(32);
        expect(firstTrackDifference(theirs, ours, shift), kind).toBeNull();
      }
    },
    LONG,
  );

  it(
    'carries the samples ffmpeg’s HLS output carries',
    async () => {
      // Bytes and order only: ffmpeg moves its output's times (by the B-frame reorder delay, and again where the
      // default test file joins two films), so the file itself is the reference for times (above).
      const ref = await ffmpegHls(file, SEG_SEC, await mkdtemp(join(dir, 'hls-')));
      for (const kind of ['video', 'audio'] as const)
        expect(firstTrackDifference(track(ref.segments, kind), track(want, kind), null), kind).toBeNull();
    },
    LONG,
  );
});

describe('variants', () => {
  it('come from the options sw.ts reads, so a new option is tested without editing this file', async () => {
    const source = `open({ exact: q.get('exact') === '1', tail: q.get('tail') === 'exact', x: q.get('x') === 'y' })`;
    expect(await variantQueries(source)).toEqual([
      '',
      'exact=1',
      'tail=exact',
      'exact=1&tail=exact',
      'x=y',
      'exact=1&x=y',
      'tail=exact&x=y',
      'exact=1&tail=exact&x=y',
    ]);
    expect(variants).toEqual(expect.arrayContaining(['exact=1', 'tail=exact', 'stream=1', 'index=early', 'pre0=1']));
  });
});
