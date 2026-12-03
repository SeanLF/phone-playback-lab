// The lab's test media: three Blender open movies (CC BY), checked against the SHA-256 recorded here, and the
// variants tools/media.ts encodes from them into www/media/. The shared filters and muxer flags are in
// tools/media.ts. README's "Test media" section explains why each variant is there.

export interface Source {
  id: 'sintel' | 'tos' | 'bbb';
  title: string;
  url: string;
  /** SHA-256 and size of the download (a zip for Sintel and Big Buck Bunny). */
  sha256: string;
  size: number;
  /** The film inside the zip, if the download is one. */
  inner?: string;
  licence: string;
  attribution: string;
}

const CC_BY_3 = 'CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/)';

export const SOURCES: Source[] = [
  {
    id: 'sintel',
    title: 'Sintel',
    url: 'https://download.blender.org/durian/movies/Sintel.2010.720p.mkv.zip',
    sha256: 'd252f898641b20f51c64206f31063e659c28b152a9d988936736d1b56e6e4db3',
    size: 681285470,
    inner: 'Sintel.2010.720p.mkv',
    licence: CC_BY_3,
    attribution: '"Sintel" © copyright Blender Foundation | durian.blender.org, CC BY 3.0',
  },
  {
    id: 'tos',
    title: 'Tears of Steel',
    url: 'https://download.blender.org/demo/movies/ToS/tears_of_steel_720p.mov',
    sha256: 'efa9062d9cdb7a338e40ad530dfdf234806743f29ae6a1a136b97ece4e588e8f',
    size: 372178639,
    licence: CC_BY_3,
    attribution: '"Tears of Steel" (CC) Blender Foundation | mango.blender.org, CC BY 3.0',
  },
  {
    id: 'bbb',
    title: 'Big Buck Bunny',
    url: 'https://download.blender.org/peach/bigbuckbunny_movies/big_buck_bunny_720p_h264.mov.zip',
    sha256: 'b0c9ade80b086179feee41514929de583966eec87c703575d97f051f88b33b67',
    size: 416751396,
    inner: 'big_buck_bunny_720p_h264.mov',
    licence: CC_BY_3,
    attribution: '"Big Buck Bunny" (c) copyright 2008, Blender Foundation | www.bigbuckbunny.org, CC BY 3.0',
  },
];

export interface Variant {
  file: string;
  /** Sources in play order. With `clipSec`, take the first seconds of each source. */
  from: Source['id'][];
  clipSec?: number;
  container: string;
  video: string | null;
  audio: string;
  /** ffmpeg output options (codecs, muxer flags), after the shared ones. */
  args: string[];
  why: string;
}

const CLIP_SEC = 300;
// Keyframes at most 4 s apart (96 frames at 24 fps), and at scene cuts: segments of 1 to 4 s, like most films.
// VBV rate control can vary with frame thread scheduling. See the issue #22 evidence in docs/decisions.md.
export const X264 = [
  '-c:v',
  'libx264',
  '-preset',
  'medium',
  '-crf',
  '20',
  '-maxrate',
  '6M',
  '-bufsize',
  '12M',
  '-profile:v',
  'high',
  '-x264-params',
  'keyint=96:min-keyint=24:scenecut=40:threads=1',
];
export const X265 = [
  '-c:v',
  'libx265',
  '-preset',
  'medium',
  '-crf',
  '24',
  '-x265-params',
  'keyint=96:min-keyint=24:log-level=error',
];
export const SVTAV1 = ['-c:v', 'libsvtav1', '-preset', '8', '-crf', '35', '-g', '96', '-svtav1-params', 'lp=4'];
export const AAC = ['-c:a', 'aac', '-b:a', '160k'];
export const AC3 = ['-c:a', 'ac3', '-b:a', '192k'];
export const EAC3 = ['-c:a', 'eac3', '-b:a', '224k'];
export const OPUS = ['-c:a', 'libopus', '-b:a', '128k'];
const FRAG = ['-movflags', '+frag_keyframe+empty_moov+default_base_moof'];
export const HVC1 = ['-tag:v', 'hvc1'];

export const VARIANTS: Variant[] = [
  {
    file: 'long-h264-eac3.mkv',
    from: ['sintel', 'tos', 'bbb'],
    container: 'Matroska',
    video: 'H.264',
    audio: 'E-AC-3',
    args: [...X264, ...EAC3],
    why: 'Default seek-test file: the three films back to back (37 min), so the 5–25 min jump plan applies',
  },
  {
    file: 'clip-h264-aac.mp4',
    from: ['tos'],
    clipSec: CLIP_SEC,
    container: 'MP4, index first (faststart)',
    video: 'H.264',
    audio: 'AAC',
    args: [...X264, ...AAC, '-movflags', '+faststart'],
    why: 'The common web MP4: index at the front',
  },
  {
    file: 'clip-h264-aac-frag.mp4',
    from: ['tos'],
    clipSec: CLIP_SEC,
    container: 'MP4, fragmented',
    video: 'H.264',
    audio: 'AAC',
    args: [...X264, ...AAC, ...FRAG],
    why: 'Fragmented MP4: no up-front sample index to read',
  },
  {
    file: 'clip-hevc-ac3.mkv',
    from: ['tos'],
    clipSec: CLIP_SEC,
    container: 'Matroska',
    video: 'HEVC',
    audio: 'AC-3',
    args: [...X265, ...AC3],
    why: 'HEVC and AC-3 in Matroska, the Service Worker path with another codec pair',
  },
  {
    file: 'clip-hevc-eac3.mp4',
    from: ['tos'],
    clipSec: CLIP_SEC,
    container: 'MP4, index last',
    video: 'HEVC (hvc1)',
    audio: 'E-AC-3',
    args: [...X265, ...HVC1, ...EAC3],
    why: 'HEVC tagged hvc1 (Safari refuses hev1 in MP4); index at the end, so opening reads the tail',
  },
  {
    file: 'clip-av1-opus.webm',
    from: ['tos'],
    clipSec: CLIP_SEC,
    container: 'WebM',
    video: 'AV1',
    audio: 'Opus',
    args: [...SVTAV1, ...OPUS],
    why: 'AV1 and Opus in WebM',
  },
  {
    file: 'clip-av1-aac-frag.mp4',
    from: ['tos'],
    clipSec: CLIP_SEC,
    container: 'MP4, fragmented',
    video: 'AV1',
    audio: 'AAC',
    args: [...SVTAV1, ...AAC, ...FRAG],
    why: 'AV1 in fragmented MP4: the case MediaSource on iPhone fails to play',
  },
  {
    file: 'audio-aac.m4a',
    from: ['sintel'],
    clipSec: CLIP_SEC,
    container: 'MP4 audio (M4A)',
    video: null,
    audio: 'AAC',
    args: [...AAC, '-movflags', '+faststart'],
    why: 'Audio only',
  },
  {
    file: 'audio-eac3.mka',
    from: ['sintel'],
    clipSec: CLIP_SEC,
    container: 'Matroska audio (MKA)',
    video: null,
    audio: 'E-AC-3',
    args: EAC3,
    why: 'Audio only, a codec MediaSource players must decode themselves',
  },
  {
    file: 'audio-opus.webm',
    from: ['sintel'],
    clipSec: CLIP_SEC,
    container: 'WebM audio',
    video: null,
    audio: 'Opus',
    args: OPUS,
    why: 'Audio only',
  },
  {
    file: 'audio-mp3.mp3',
    from: ['sintel'],
    clipSec: CLIP_SEC,
    container: 'MP3',
    video: null,
    audio: 'MP3',
    args: ['-c:a', 'libmp3lame', '-b:a', '192k', '-write_xing', '0'],
    why: 'Audio only, no container index at all',
  },
];
