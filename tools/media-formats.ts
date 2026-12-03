// The format matrix's files (#15): 60 s of Tears of Steel in each codec pair of ui/formats.ts, in Matroska (through the
// Service Worker) and MP4 (straight to Safari's player), for `mise run media`. One clip, one picture and one sound
// format, the same keyframe spacing as the other recipes. Encoders are the ones the local ffmpeg has.
import { AUDIO_CODECS, type AudioCodec, type Format, formats, type VideoCodec } from '../ui/formats.ts';
import { AAC, AC3, EAC3, HVC1, OPUS, SVTAV1, type Variant, X264, X265 } from './media-recipes.ts';

const CLIP_SEC = 60;
// VP9 for a clip: constant quality, keyframes at most 4 s apart.
const VP9 = ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '34', '-deadline', 'good', '-cpu-used', '4', '-g', '96'];

const VIDEO: Record<VideoCodec, { name: string; args: string[] }> = {
  h264: { name: 'H.264', args: X264 },
  hevc: { name: 'HEVC', args: X265 },
  av1: { name: 'AV1', args: SVTAV1 },
  vp9: { name: 'VP9', args: VP9 },
};
// Vorbis, DTS and TrueHD are experimental in ffmpeg's own encoders (-strict -2); Vorbis needs an explicit bit rate.
const AUDIO: Record<AudioCodec, { name: string; args: string[] }> = {
  aac: { name: 'AAC', args: AAC },
  ac3: { name: 'AC-3', args: AC3 },
  eac3: { name: 'E-AC-3', args: EAC3 },
  opus: { name: 'Opus', args: OPUS },
  vorbis: { name: 'Vorbis', args: ['-c:a', 'vorbis', '-strict', '-2', '-b:a', '128k'] },
  flac: { name: 'FLAC', args: ['-c:a', 'flac'] },
  dts: { name: 'DTS', args: ['-c:a', 'dca', '-strict', '-2', '-b:a', '768k'] },
  truehd: { name: 'TrueHD', args: ['-c:a', 'truehd', '-strict', '-2'] },
};
if (Object.keys(AUDIO).length !== AUDIO_CODECS.length) throw new Error('an audio codec has no recipe');

function variant(f: Format): Variant {
  const v = VIDEO[f.video];
  const a = AUDIO[f.audio];
  const mp4 = f.container === 'mp4';
  return {
    file: f.file,
    from: ['tos'],
    clipSec: CLIP_SEC,
    container: mp4 ? 'MP4, index first (faststart)' : 'Matroska',
    video: v.name,
    audio: a.name,
    // MP4 refuses HEVC tagged hev1 in Safari, so it is tagged hvc1 there.
    args: [
      ...v.args,
      ...(mp4 && f.video === 'hevc' ? HVC1 : []),
      ...a.args,
      ...(mp4 ? ['-movflags', '+faststart'] : []),
    ],
    why: `Format matrix (#15): ${v.name} with ${a.name} in ${mp4 ? 'MP4, played as it is' : 'Matroska, played through the Service Worker'}`,
  };
}

export const FORMAT_VARIANTS: Variant[] = [...formats('mkv'), ...formats('mp4')].map(variant);
