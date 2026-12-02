// The differential check catches a broken variant: here exact ranges are made to end each segment one cluster
// early (every video cue moved to the cluster of the cue before it), the "span off by one cluster" mistake.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { firstDifference, segmentsOf, shortFile } from './differential.ts';
import { play } from './sw-node.ts';

vi.mock('../spikes/sw-hls/collect.ts', async (real) => {
  const collect = await real<{ videoCuePositions: (...args: unknown[]) => Promise<Map<number, number>> }>();
  return {
    ...collect,
    videoCuePositions: async (...args: unknown[]) => {
      const cues = [...(await collect.videoCuePositions(...args))].sort(([a], [b]) => a - b);
      return new Map(cues.map(([ms], i) => [ms, (cues[Math.max(0, i - 1)] as [number, number])[1]]));
    },
  };
});

let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'differential-'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

it('reports a variant whose spans are off by one cluster', async () => {
  const file = await shortFile(dir);
  // 8 s segments hold two keyframes, so two clusters: the broken span stops after the first.
  const plain = segmentsOf(await play(file, 8, ''));
  const broken = segmentsOf(await play(file, 8, 'exact=1&tail=exact'));
  expect(firstDifference(plain, broken)).toMatch(/^seg-0 video sample 96 of 192\/96: got none/);
}, 120_000);
