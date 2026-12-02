// Properties of what a session plans (plan.ts) on any cluster layout an MKV muxer writes: keyframes on whole
// milliseconds (the default TimestampScale), each starting a Cluster (as ffmpeg's muxer does, and as collect.ts
// assumes), with clusters holding no keyframe between them (split by size, audio only) and the Cues after the last.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { exactSpan, planSegments, playlistOf } from './plan.ts';

interface Layout {
  /** Keyframe times (s), the first at 0. */
  keyframes: number[];
  durationSec: number;
  /** Cluster position of each keyframe, by time in ms (what collect.ts's videoCuePositions returns). */
  cues: Map<number, number>;
  /** Every Cluster's position, keyframe or not. */
  clusters: Set<number>;
  firstCluster: number;
  size: number;
}

// Per keyframe: the sizes of its own cluster and of any clusters without a keyframe after it.
const clusterRun = fc.array(fc.integer({ min: 1, max: 3 << 20 }), { minLength: 1, maxLength: 4 });

const layout: fc.Arbitrary<Layout> = fc
  // Gaps between keyframes: from one frame at 60 fps to 12 s.
  .array(fc.integer({ min: 17, max: 12_000 }), { maxLength: 60 })
  .chain((gapsMs) =>
    fc.record({
      gapsMs: fc.constant(gapsMs),
      // The last frame lasts at least one frame.
      tailMs: fc.integer({ min: 17, max: 12_000 }),
      firstCluster: fc.integer({ min: 40, max: 10_000 }),
      runs: fc.array(clusterRun, { minLength: gapsMs.length + 1, maxLength: gapsMs.length + 1 }),
      cuesSize: fc.integer({ min: 0, max: 1 << 20 }),
    }),
  )
  .map(({ gapsMs, tailMs, firstCluster, runs, cuesSize }) => {
    const ms = [0];
    for (const gap of gapsMs) ms.push((ms.at(-1) ?? 0) + gap);
    const cues = new Map<number, number>();
    const clusters = new Set<number>();
    let pos = firstCluster;
    ms.forEach((t, i) => {
      cues.set(t, pos);
      for (const size of runs[i] ?? []) {
        clusters.add(pos);
        pos += size;
      }
    });
    return {
      keyframes: ms.map((t) => t / 1000),
      durationSec: ((ms.at(-1) ?? 0) + tailMs) / 1000,
      cues,
      clusters,
      firstCluster,
      size: pos + cuesSize,
    };
  });

const segSec = fc.integer({ min: 1, max: 10 });
const close = (a: number, b: number) => Math.abs(a - b) < 1e-6;

describe('segment plan', () => {
  it('cuts contiguous segments, each on a keyframe, whose durations sum to the file', () => {
    fc.assert(
      fc.property(layout, segSec, (f, sec) => {
        const plan = planSegments(f.keyframes, f.durationSec, sec);
        expect(plan.length).toBeGreaterThan(0);
        plan.forEach((s, i) => {
          expect(s.sequence).toBe(i);
          expect(f.keyframes).toContain(s.startSec);
          expect(s.durationSec).toBeGreaterThan(0);
          const next = plan[i + 1];
          if (next) expect(close(next.startSec, s.startSec + s.durationSec)).toBe(true);
        });
        expect(plan[0]?.startSec).toBe(0);
        expect(
          close(
            plan.reduce((n, s) => n + s.durationSec, 0),
            f.durationSec,
          ),
        ).toBe(true);
      }),
    );
  });

  it('in exact mode, gives each segment a non-empty span from its own cluster, the spans covering the file', () => {
    fc.assert(
      fc.property(layout, segSec, (f, sec) => {
        const plan = planSegments(f.keyframes, f.durationSec, sec);
        const spans = plan.map((_, i) => exactSpan(f.cues, plan, i, i + 1, f.size));
        let at = f.firstCluster;
        for (const span of spans) {
          if (!span) throw new Error('a segment without a span');
          const [from, to] = span;
          expect(from).toBe(at); // contiguous: each starts where the last ended
          expect(f.clusters.has(from)).toBe(true);
          expect(to).toBeGreaterThan(from);
          at = to;
        }
        expect(at).toBe(f.size);
      }),
    );
  });

  it("in exact mode, a run of segments spans from the first's span to the last's", () => {
    fc.assert(
      fc.property(layout, segSec, fc.nat(), fc.integer({ min: 1, max: 4 }), (f, sec, pick, n) => {
        const plan = planSegments(f.keyframes, f.durationSec, sec);
        const first = pick % plan.length;
        const last = Math.min(plan.length, first + n) - 1;
        expect(exactSpan(f.cues, plan, first, first + n, f.size)).toEqual([
          exactSpan(f.cues, plan, first, first + 1, f.size)?.[0],
          exactSpan(f.cues, plan, last, last + 1, f.size)?.[1],
        ]);
      }),
    );
  });
});

describe('playlist', () => {
  // RFC 8216 4.3.3.1: each EXTINF, rounded to the nearest integer, is at most the target duration; Safari refuses
  // playlists that break it. Ceil is the stricter form.
  it('declares a target duration of at least every EXTINF, rounded up, and lists every segment in order', () => {
    fc.assert(
      fc.property(layout, segSec, (f, sec) => {
        const plan = planSegments(f.keyframes, f.durationSec, sec);
        const text = playlistOf(plan);
        const target = /^#EXT-X-TARGETDURATION:(\d+)$/m.exec(text)?.[1];
        const extinf = [...text.matchAll(/^#EXTINF:([\d.]+),\n(.+)$/gm)];
        expect(target).toBeDefined();
        expect(extinf.map((m) => m[2])).toEqual(plan.map((s) => `seg-${s.sequence}.m4s`));
        for (const m of extinf) expect(Number(target)).toBeGreaterThanOrEqual(Math.ceil(Number(m[1])));
        expect(text.trimEnd().endsWith('#EXT-X-ENDLIST')).toBe(true);
      }),
    );
  });
});
