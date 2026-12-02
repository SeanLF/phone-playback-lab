import { describe, expect, it } from 'vitest';
import { badLinkJumps } from './fixtures/bad-link-jumps.ts';
import { etaError, replayJumps } from './fixtures/evaluate.ts';
import { replayMessages } from './fixtures/replay.ts';
import { HLSJS_MSE, LoadProgress, neededSegments, type PlayerProfile, SAFARI_HLS, segmentAt } from './load-progress.ts';
import { ringLabel } from './load-ring.ts';
import { parseSwStat, type SwStat } from './sw-stats-protocol.ts';

// The segment layout of the default test file (media/long-h264-eac3.mkv), read from its Cues.
const plan = badLinkJumps.plan;

describe('neededSegments', () => {
  it('finds the segment holding a time', () => {
    expect(segmentAt(plan, 0)).toBe(0);
    expect(segmentAt(plan, 600)).toBe(198); // 598.083–600.625
    expect(segmentAt(plan, 1e9)).toBe(plan.startsSec.length - 1);
  });
  it("Safari's rule: segments until 4 s of media past the target", () => {
    expect(neededSegments(plan, 600, SAFARI_HLS.rule)).toEqual([198, 199, 200]); // 0.6 + 1.4 s, then 4.3 s
    expect(neededSegments(plan, 1500, SAFARI_HLS.rule)).toEqual([474, 475]); // 3.0 + 1.9 s
    expect(neededSegments(plan, 11.958, SAFARI_HLS.rule)).toEqual([3]); // 4.0 s in the target alone
  });
  it('hls.js (uncalibrated): the target segment only', () => {
    expect(HLSJS_MSE.calibrated).toBe(false);
    expect(neededSegments(plan, 1200, HLSJS_MSE.rule)).toEqual([370]);
  });
  it('a segment-count rule, clamped at the end', () => {
    expect(neededSegments(plan, 600, { kind: 'segments', count: 3 })).toEqual([198, 199, 200]);
    const last = plan.startsSec.length - 1;
    expect(neededSegments(plan, plan.endSec - 0.1, { kind: 'segments', count: 3 })).toEqual([last]);
  });
});

// A two-segment plan, needing both (the segment rule keeps the arithmetic obvious).
const two: PlayerProfile = { id: 't', rule: { kind: 'segments', count: 2 }, settleMs: 100, calibrated: false };
const tiny: SwStat = { type: 'plan', startsSec: [0, 2, 4], bytes: [1000, 1000, 1000], endSec: 6, at: 0 };

describe('LoadProgress', () => {
  it('waits for the plan, then for the first byte, with no estimate before any throughput', () => {
    const m = new LoadProgress(two);
    m.start(0, 0);
    expect(m.view(10)).toBeNull();
    m.feed(tiny);
    expect(m.view(10)).toEqual({ fraction: 0, etaMs: null, phase: 'waiting for first byte' });
  });

  it('counts bytes of the needed segments only, never reaches 1 before the last is handed over', () => {
    const m = new LoadProgress(two);
    m.feed(tiny);
    m.start(0, 0);
    m.feed({ type: 'request-timing', ttfbMs: 200, bytes: 1, ms: 300, at: 0 });
    m.feed({ type: 'bytes', seg: 0, bytesSoFar: 500, at: 100 });
    m.feed({ type: 'bytes', seg: 0, bytesSoFar: 1000, at: 600 }); // 1 byte/ms
    m.feed({ type: 'bytes', seg: 2, bytesSoFar: 1000, at: 600 }); // not needed
    const v = m.view(600);
    expect(v?.phase).toBe('downloading');
    expect(v?.fraction).toBe(0.5);
    expect(v?.etaMs).toBeCloseTo(1000 / 1 + 100, 0); // the rest at 1 byte/ms, then Safari's settle
    m.feed({ type: 'bytes', seg: 1, bytesSoFar: 1000, at: 1600 });
    m.feed({ type: 'segment-ready', seg: 0, at: 1600 });
    expect(m.view(1600)?.fraction).toBe(0.99);
    m.feed({ type: 'segment-ready', seg: 1, at: 1700 });
    expect(m.view(1700)).toEqual({ fraction: 1, etaMs: 100, phase: 'starting playback' });
  });

  it('never goes backwards, even when held bytes drop', () => {
    const m = new LoadProgress(two);
    m.feed(tiny);
    m.start(0, 0);
    m.feed({ type: 'bytes', seg: 0, bytesSoFar: 800, at: 100 });
    expect(m.view(100)?.fraction).toBe(0.4);
    m.feed({ type: 'bytes', seg: 0, bytesSoFar: 0, at: 200 });
    expect(m.view(200)?.fraction).toBe(0.4);
  });

  it('a new jump starts from zero; hand-overs from before it do not count', () => {
    const m = new LoadProgress(two);
    m.feed(tiny);
    m.feed({ type: 'segment-ready', seg: 1, at: 50 });
    m.feed({ type: 'segment-ready', seg: 2, at: 50 });
    m.start(2.5, 100);
    m.feed({ type: 'bytes', seg: 1, bytesSoFar: 1000, at: 150 });
    m.feed({ type: 'bytes', seg: 2, bytesSoFar: 1000, at: 150 });
    expect(m.view(150)).toMatchObject({ fraction: 0.99, phase: 'downloading' });
  });

  it('counts the estimate down between messages', () => {
    const m = new LoadProgress(two);
    m.feed(tiny);
    m.start(0, 0);
    m.feed({ type: 'bytes', seg: 0, bytesSoFar: 200, at: 300 });
    m.feed({ type: 'bytes', seg: 0, bytesSoFar: 400, at: 500 }); // 1 byte/ms
    expect(m.view(500)?.etaMs).toBeCloseTo(1600 + 100, 0);
    expect(m.view(900)?.etaMs).toBeCloseTo(1300, 0);
  });
});

// Synthetic timing on a real layout: the requests' times come from the simulated bad link's model (300–450 ms to
// first byte, 15 Mbit/s; tools/bad-link-sim.ts), not from a measured round, over the default file's real segments.
// So this checks the estimator's arithmetic and phases against a known link, not Safari's real timing.
describe('replay of a test on the simulated bad link (sws2x; modelled timings, real layout)', () => {
  const runs = replayJumps(badLinkJumps, SAFARI_HLS);
  it('turns the log into valid protocol messages', () => {
    const msgs = replayMessages(badLinkJumps);
    expect(msgs.every((m) => parseSwStat(m) !== null)).toBe(true);
    expect(msgs.filter((m) => m.type === 'segment-ready').length).toBeGreaterThan(10);
  });
  it('fraction only moves forward and stays under 1 until the needed segments are handed over', () => {
    expect(runs).toHaveLength(5);
    for (const r of runs) {
      const fs = r.views.map((v) => v.fraction);
      expect(fs).toEqual([...fs].sort((a, b) => a - b));
      for (const v of r.views) expect(v.fraction === 1).toBe(v.phase === 'starting playback');
    }
  });
  it('estimates the time to picture within a few hundred ms from halfway on', () => {
    const e = etaError(runs);
    expect(e['50%']?.n).toBe(5);
    expect(e['50%']?.medianAbsMs).toBeLessThan(300);
    expect(e['75%']?.medianAbsMs).toBeLessThan(200);
  });
});

describe('ringLabel', () => {
  it('says only what is known', () => {
    expect(ringLabel({ fraction: 0, etaMs: 2000, phase: 'waiting for first byte' })).toBe('Waiting for the network');
    expect(ringLabel({ fraction: 0.624, etaMs: 1440, phase: 'downloading' })).toBe('62% · about 1.4 s');
    expect(ringLabel({ fraction: 0.3, etaMs: null, phase: 'downloading' })).toBe('30%');
    expect(ringLabel({ fraction: 0.5, etaMs: 12_400, phase: 'downloading' })).toBe('50% · about 12 s');
    expect(ringLabel({ fraction: 0.99, etaMs: 0, phase: 'downloading' })).toBe('99% · about 0.1 s');
    expect(ringLabel({ fraction: 1, etaMs: 100, phase: 'starting playback' })).toBe('100%');
  });
});
