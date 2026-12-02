// Builds one fMP4 media segment from its packets (what processSegmentWithAbort does without transcoding), with
//   - exact collection (collect.ts) when cue positions are given, and
//   - per-keyframe output when `emit` is given: each GOP is muxed and handed out as soon as its packets are read.
// Mediabunny's fragmented-MP4 muxer cuts fragments only at video keyframes, so a GOP is the smallest unit that can be
// produced without writing moof/trun boxes by hand; a segment holding one keyframe still comes out in one piece.
import type { DemuxResult } from '@psv/pipeline/demux.js';
import { muxToFmp4 } from '@psv/pipeline/mux.js';
import { processSegmentWithAbort } from '@psv/pipeline/segment-processor.js';
import type { PlannedSegment } from '@psv/pipeline/types.js';
import { type AudioStart, audioCursor, cueAt, type Packet, videoCursor } from './collect.ts';

export interface BuildCtx {
  demux: DemuxResult;
  plan: PlannedSegment[];
  /** Keyframe times (s), sorted: where a segment can be split into fragments. */
  keyframes: number[];
  /** Exact mode: cluster position of each video keyframe cue (collect.ts); null for the stock collection. */
  cues: Map<number, number> | null;
}

export interface Built {
  media: Uint8Array;
  init: Uint8Array | null;
  /** 0 from buildStock: it does not report fragments. */
  fragments: number;
  /** How audio found its first packet: 'cluster' (exact), 'lookup' (stock or exact fallback), '-' (no audio). */
  audioFrom: string;
}

const EPS = 1e-3;

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

async function mux(d: DemuxResult, videoPackets: Packet[], audioPackets: Packet[]) {
  const r = await muxToFmp4({
    videoPackets,
    audioPackets,
    videoCodec: d.videoCodec,
    audioCodec: d.audioCodec ?? 'aac', // native HLS plays E-AC-3, AC-3, Opus, FLAC, AAC as they are
    videoDecoderConfig: d.videoDecoderConfig,
    audioDecoderConfig: d.audioDecoderConfig,
  });
  return { init: r.init, media: concat(r.media) };
}

export async function buildSegment(
  ctx: BuildCtx,
  index: number,
  signal?: AbortSignal,
  emit?: (fragment: Uint8Array) => void,
): Promise<Built> {
  const seg = ctx.plan[index];
  if (!seg) throw new Error(`no segment ${index}`);
  const start = seg.startSec;
  const end = start + seg.durationSec;
  const next = ctx.plan[index + 1];
  const stopPos = ctx.cues && next ? cueAt(ctx.cues, next.startSec) : undefined;
  const { cursor: video, first } = await videoCursor(ctx.demux, start, end, stopPos);
  const cuts = emit ? [...ctx.keyframes.filter((k) => k > start + EPS && k < end - EPS), end] : [end];
  const parts: Uint8Array[] = [];
  let init: Uint8Array | null = null;
  let audio: AudioStart | null | undefined;
  for (const cut of cuts) {
    const v = await video.until(cut, signal);
    audio ??= await audioCursor(ctx.demux, start, v, ctx.cues ? { key: first, stopPos } : null);
    const a = (await audio?.cursor.until(cut, signal)) ?? [];
    if (v.length === 0 && a.length === 0) continue;
    signal?.throwIfAborted();
    const r = await mux(ctx.demux, v, a);
    init ??= r.init;
    parts.push(r.media);
    emit?.(r.media);
  }
  return { media: concat(parts), init, fragments: parts.length, audioFrom: audio?.how ?? '-' };
}

/** playsvideo's own segment build (processSegmentWithAbort), unchanged: the baseline. */
export async function buildStock(ctx: BuildCtx, index: number, signal?: AbortSignal): Promise<Built> {
  const d = ctx.demux;
  const r = await processSegmentWithAbort(
    {
      videoSink: d.videoSink,
      audioSink: d.audioSink,
      videoCodec: d.videoCodec,
      audioCodec: d.audioCodec,
      videoDecoderConfig: d.videoDecoderConfig,
      audioDecoderConfig: d.audioDecoderConfig,
      plan: ctx.plan,
      doTranscode: false, // native HLS plays E-AC-3, AC-3, Opus, FLAC, AAC as they are
      transcodeAudio: () => Promise.reject(new Error('no transcode in spike')),
      ...(d.audioCodec === null ? {} : { sourceCodec: d.audioCodec }),
    },
    index,
    signal,
  );
  return { media: r.mediaData, init: r.initSegment, fragments: 0, audioFrom: '-' };
}
