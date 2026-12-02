// What a session plans from the file's keyframe index, before any segment is built: the segments, their playlist
// and, in exact mode, the bytes a run of segments lives in. Pure, so plan.test.ts can check it on any layout.
import { generateVodPlaylist } from '@psv/pipeline/playlist.js';
import { buildSegmentPlan } from '@psv/pipeline/segment-plan.js';
import type { PlannedSegment } from '@psv/pipeline/types.js';
import { cueAt } from './collect.ts';

/** Segments cut on the first keyframe at or after each multiple of segSec (playsvideo's planner, as FFmpeg cuts). */
export const planSegments = (keyframes: number[], durationSec: number, segSec: number): PlannedSegment[] =>
  buildSegmentPlan({ keyframeTimestampsSec: keyframes, durationSec, targetSegmentDurationSec: segSec });

/** The media playlist: every segment, after the init segment. */
export const playlistOf = (plan: PlannedSegment[]): string =>
  generateVodPlaylist({
    targetDuration: Math.ceil(Math.max(...plan.map((s) => s.durationSec))),
    mediaSequence: 0,
    mapUri: 'init.mp4',
    entries: plan.map((s) => ({ uri: `seg-${s.sequence}.m4s`, durationSec: s.durationSec })),
    endList: true,
  }).replace('#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-INDEPENDENT-SEGMENTS');

/**
 * Exact mode: segments first..upTo-1 live from the cluster holding segment first's keyframe to the cluster holding
 * segment upTo's keyframe (the file's end after the last segment): what collect.ts reads, nothing before, nothing
 * after. Null when a keyframe has no cue.
 */
export function exactSpan(
  cues: Map<number, number>,
  plan: PlannedSegment[],
  first: number,
  upTo: number,
  size: number,
): [number, number] | null {
  const seg = plan[first];
  const from = seg && cueAt(cues, seg.startSec);
  const after = plan[upTo];
  const to = after ? cueAt(cues, after.startSec) : size;
  return from === undefined || to === undefined ? null : [from, to];
}
