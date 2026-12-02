// Packet collection for one segment, as playsvideo's collectPacketsInRange does it, with an "exact" mode that keeps
// every read inside the clusters the segment's packets live in.
//
// Mediabunny's Matroska demuxer always loads whole clusters, so the smallest input for a segment is
// [cluster holding its keyframe, cluster holding the next segment's keyframe). The stock collection reads more:
//   - the end: it stops at the first packet at or past the segment's end, and finding that packet loads the whole
//     next cluster (~1.5 MB here) just to learn that the previous packet was the last one;
//   - the start: the audio packet covering the keyframe's time usually sits at the end of the previous cluster, so
//     the audio lookup loads that cluster too (and may walk forward from an earlier cue to reach it).
// Exact mode stops at the last block of the cluster before the next keyframe's cluster, and starts audio at the first
// audio block at or after the keyframe in the keyframe's own cluster. The frame that straddles the keyframe is
// already the last audio packet of the previous segment, so contiguous playback loses nothing; after a seek, audio
// starts at most one frame (~32 ms) after video.
//
// Mediabunny has no public API for cue positions or a packet's cluster; like playsvideo's readClusterIndex, this
// reads its internals and falls back to the stock behaviour when they are missing.
import type { DemuxResult } from '@psv/pipeline/demux.js';

type Sink = DemuxResult['videoSink'];
export type Packet = NonNullable<Awaited<ReturnType<Sink['getFirstPacket']>>>;

// Same values as playsvideo's segment-processor.
const MAX_SEGMENT_KEYFRAME_REWIND_SEC = 0.5;
const MAX_AUDIO_PREROLL_SEC = 0.75;

interface TrackData {
  blocks: { duration: number }[];
  presentationTimestamps: { timestamp: number; blockIndex: number }[];
}
interface Cluster {
  elementEndPos: number;
  segment: { timestampFactor: number };
  trackData: Map<number, TrackData>;
}
interface Backing {
  internalTrack: {
    id: number;
    segment: unknown;
    demuxer: { readCluster(pos: number, segment: unknown): Promise<Cluster> };
  };
  packetToClusterLocation: WeakMap<Packet, { cluster: Cluster; blockIndex: number }>;
  fetchPacketInCluster(cluster: Cluster, blockIndex: number, options: object): Promise<Packet | null>;
}
const backingOf = (track: unknown): Backing | null => {
  const b = (track as { _backing?: Partial<Backing> } | null)?._backing;
  return b?.packetToClusterLocation && b.fetchPacketInCluster && b.internalTrack ? (b as Backing) : null;
};

/** Cluster position of each video keyframe cue, by time in whole milliseconds. Empty if unavailable. */
export async function videoCuePositions(demux: DemuxResult): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  try {
    const d = (await (demux.input as unknown as { _getDemuxer(): Promise<unknown> })._getDemuxer()) as {
      segments?: {
        timestampFactor?: number;
        cuePoints?: { time: number; trackId: number; clusterPosition: number }[];
      }[];
    };
    const seg = d.segments?.[0];
    const id = backingOf(demux.videoTrack)?.internalTrack.id;
    const factor = seg?.timestampFactor;
    if (!seg?.cuePoints || id === undefined || !factor) return out;
    for (const c of seg.cuePoints)
      if (c.trackId === id) out.set(Math.round((c.time / factor) * 1000), c.clusterPosition);
  } catch {
    // no cues: exact mode falls back to the stock collection
  }
  return out;
}

export const cueAt = (cues: Map<number, number>, sec: number): number | undefined => cues.get(Math.round(sec * 1000));

/** Packets of one track in decode order, handed out up to a time bound at a time. */
class Cursor {
  private readonly sink: Sink;
  private cur: Packet | null;
  /** True when p is the last packet the segment may need (exact mode); reading past it would load the next cluster. */
  private readonly lastNeeded: LastNeeded | undefined;

  constructor(sink: Sink, first: Packet | null, lastNeeded?: LastNeeded) {
    this.sink = sink;
    this.cur = first;
    this.lastNeeded = lastNeeded;
  }

  /** Packets before endSec, in decode order (collectPacketsInRange's rule), resuming where the last call stopped. */
  async until(endSec: number, signal?: AbortSignal): Promise<Packet[]> {
    const out: Packet[] = [];
    while (this.cur && this.cur.timestamp < endSec) {
      signal?.throwIfAborted();
      const p = this.cur;
      if (!p.isMetadataOnly && p.timestamp >= 0) out.push(p);
      if (await this.lastNeeded?.(p)) {
        this.cur = null;
        break;
      }
      const next = await this.sink.getNextPacket(p);
      this.cur = next && next.sequenceNumber !== p.sequenceNumber ? next : null;
    }
    return out;
  }
}

type LastNeeded = (p: Packet) => Promise<boolean>;

/**
 * Exact mode: p is its track's last block before stopPos (the next keyframe's cluster). Clusters between p's cluster
 * and stopPos (small audio- or subtitle-only ones occur) are inside the fetched range, so they are checked here;
 * Mediabunny's own search for the next block would carry on into the cluster at stopPos.
 */
function endsBefore(track: unknown, stopPos: number): LastNeeded | undefined {
  const b = backingOf(track);
  if (!b) return undefined;
  const { id, demuxer, segment } = b.internalTrack;
  return async (p) => {
    const loc = b.packetToClusterLocation.get(p);
    if (!loc || loc.blockIndex !== (loc.cluster.trackData.get(id)?.blocks.length ?? 0) - 1) return false;
    try {
      for (let pos = loc.cluster.elementEndPos; pos < stopPos; ) {
        const c = await demuxer.readCluster(pos, segment);
        if (c.trackData.has(id) || c.elementEndPos <= pos) return false;
        pos = c.elementEndPos;
      }
      return true;
    } catch {
      return false; // not a cluster there (Void, Cues…): let Mediabunny walk on
    }
  };
}

/** The segment's first video packet: its keyframe (collectPacketsInRange with startFromKeyframe). */
export async function videoCursor(demux: DemuxResult, startSec: number, endSec: number, stopPos?: number) {
  const sink = demux.videoSink;
  let first = await sink.getKeyPacket(startSec);
  if (first && first.timestamp < startSec - MAX_SEGMENT_KEYFRAME_REWIND_SEC) {
    const next = await sink.getNextKeyPacket(first);
    if (next && next.timestamp < endSec) first = next;
  }
  first ??= await sink.getFirstPacket();
  return {
    cursor: new Cursor(sink, first, stopPos === undefined ? undefined : endsBefore(demux.videoTrack, stopPos)),
    first,
  };
}

/** playsvideo's getSegmentAudioStartSec: audio from the earliest video packet, at most MAX_AUDIO_PREROLL_SEC early. */
function audioStartSec(startSec: number, video: Packet[]): number {
  const v = video.reduce((m, p) => (Number.isFinite(p.timestamp) ? Math.min(m, p.timestamp) : m), Infinity);
  if (!Number.isFinite(v) || v >= startSec) return startSec;
  return Math.max(0, startSec - MAX_AUDIO_PREROLL_SEC, v);
}

/** Exact mode: first audio block at or after startSec in the keyframe's own cluster, or null to fall back. */
async function audioInKeyCluster(demux: DemuxResult, key: Packet | null, startSec: number): Promise<Packet | null> {
  const vb = backingOf(demux.videoTrack);
  const ab = backingOf(demux.audioTrack);
  const loc = key && vb?.packetToClusterLocation.get(key);
  if (!loc || !ab) return null;
  const t = startSec * loc.cluster.segment.timestampFactor;
  const td = loc.cluster.trackData.get(ab.internalTrack.id);
  const i = td?.presentationTimestamps.findIndex((e) => e.timestamp >= t - 1e-6) ?? -1;
  const entry = td?.presentationTimestamps[i];
  if (!td || !entry) return null;
  // The cluster's first audio block: if a whole frame fits between the keyframe and it, that frame is in the
  // previous cluster (mkvmerge put it before the keyframe), so let the stock lookup fetch it.
  const frame = td.blocks[entry.blockIndex]?.duration ?? 0;
  if (i === 0 && entry.timestamp - t > frame - 0.5) return null;
  return ab.fetchPacketInCluster(loc.cluster, entry.blockIndex, {});
}

export interface AudioStart {
  cursor: Cursor;
  /** 'cluster' when exact mode found its start in the keyframe's cluster, 'lookup' for the stock lookup. */
  how: 'cluster' | 'lookup';
}

/** The segment's audio, starting as collectPacketsInRange would, or (exact) inside the keyframe's cluster. */
export async function audioCursor(
  demux: DemuxResult,
  startSec: number,
  firstGopVideo: Packet[],
  exact: { key: Packet | null; stopPos: number | undefined } | null,
): Promise<AudioStart | null> {
  const sink = demux.audioSink;
  if (!sink) return null;
  const inCluster = exact ? await audioInKeyCluster(demux, exact.key, startSec) : null;
  const last = exact?.stopPos === undefined ? undefined : endsBefore(demux.audioTrack, exact.stopPos);
  if (inCluster) return { cursor: new Cursor(sink, inCluster, last), how: 'cluster' };
  const a = audioStartSec(startSec, firstGopVideo);
  const first = (await sink.getPacket(a)) ?? (await sink.getFirstPacket());
  return { cursor: new Cursor(sink, first, last), how: 'lookup' };
}
