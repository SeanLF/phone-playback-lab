// The format matrix (#15): which files a round plays to learn what the iPhone does with each codec, and how a
// test's evidence becomes one word. Pure: no DOM. tools/media-formats.ts encodes the files, tools/formats-round.ts
// starts the round and docs/formats.md holds the table.
import type { TestState } from './round.ts';
import { stops } from './round.ts';

export const VIDEO_CODECS = ['h264', 'hevc', 'av1', 'vp9'] as const;
export const AUDIO_CODECS = ['aac', 'ac3', 'eac3', 'opus', 'vorbis', 'flac', 'dts', 'truehd'] as const;
export type VideoCodec = (typeof VIDEO_CODECS)[number];
export type AudioCodec = (typeof AUDIO_CODECS)[number];
export type Container = 'mkv' | 'mp4';

export interface Format {
  file: string;
  video: VideoCodec;
  audio: AudioCodec;
  container: Container;
}

// What MP4 cannot carry: ffmpeg's MP4 muxer has no Vorbis mapping (ISO base media files have no Vorbis codec box).
const NOT_IN_MP4: readonly AudioCodec[] = ['vorbis'];

// Each video codec with AAC, then each audio codec with H.264; the H.264 + AAC pair is on both axes, so once.
function pairs(): [VideoCodec, AudioCodec][] {
  const out: [VideoCodec, AudioCodec][] = VIDEO_CODECS.map((v) => [v, 'aac']);
  for (const a of AUDIO_CODECS) if (a !== 'aac') out.push(['h264', a]);
  return out;
}

/** The matrix files in a container: every pair in Matroska; in MP4 those MP4 can carry. */
export function formats(container: Container): Format[] {
  return pairs()
    .filter(([, a]) => container === 'mkv' || !NOT_IN_MP4.includes(a))
    .map(([video, audio]) => ({ file: `fmt-${video}-${audio}.${container}`, video, audio, container }));
}

/** The jumps each matrix file makes: two, inside the 60 s clips. */
const MATRIX_SEEKS = [20, 40];
/** The current best Service Worker page (docs/decisions.md, 2026-12-03). */
const CURRENT_BEST = 'seg=2&exact=1&tail=exact&index=early';

/**
 * The test page for a matrix file: Matroska goes through the Service Worker (current best), MP4 straight to
 * Safari's player (direct/index.html, no worker), the comparison.
 */
export function formatPage(f: Format): string {
  const src = `src=media/${f.file}&seeks=${MATRIX_SEEKS.join(',')}`;
  return f.container === 'mkv' ? `sws/index.html?${CURRENT_BEST}&${src}` : `direct/index.html?${src}`;
}

export const matrixPages = (): string[] => [...formats('mkv'), ...formats('mp4')].map(formatPage);

// unmeasured: a picture, and the browser has no audio counter, so nothing says whether the sound decoded.
export type Verdict = 'plays' | 'picture only' | 'sound only' | 'fails' | 'hangs' | 'unmeasured' | 'not run';

export interface Observed {
  // Why the test failed (its test-failed reason), or null when it did not. Only some reasons say anything about the
  // file: see classify.
  failure: string | null;
  // A first picture reached the screen (the startup's frame callback fired).
  picture: boolean;
  // Bytes the decoders have produced (webkitVideoDecodedByteCount, webkitAudioDecodedByteCount); null where the browser
  // has no such counter (desktop WebKit under Playwright has neither): then nothing says whether the sound decoded.
  audioBytes: number | null;
  videoBytes: number | null;
  // Jumps that never showed a picture or never resumed.
  failedJumps: number;
}

/**
 * One word for a test, from how it failed when it did. The reasons the lab itself writes: "video N …" (the video
 * element's error, ui/sws.ts) is `fails`; "No result within …" (the runner's timeout, server/runner.ts) is `hangs`;
 * "Not run: …" (the runner never started it) is `not run`. Any other reason (the page threw) says nothing about the
 * file, so the evidence decides, as for a test that did not fail. Nothing decoded and no failure is `hangs`. Picture
 * without decoded audio is `picture only`, audio without picture `sound only`; both is `plays`, unless a jump
 * failed after it, which is `hangs` (it started, then stopped). With no audio counter at all, a picture that held is
 * `unmeasured`, never `plays` or `picture only`.
 */
export function classify(o: Observed): Verdict {
  if (o.failure?.startsWith('Not run:')) return 'not run';
  if (o.failure?.startsWith('video ')) return 'fails';
  if (o.failure?.startsWith('No result within')) return 'hangs';
  const picture = o.picture || (o.videoBytes ?? 0) > 0;
  const sound = (o.audioBytes ?? 0) > 0;
  if (!picture && !sound) return 'hangs';
  if (picture && o.audioBytes === null) return o.failedJumps > 0 ? 'hangs' : 'unmeasured';
  if (!sound) return 'picture only';
  if (!picture) return 'sound only';
  return o.failedJumps > 0 ? 'hangs' : 'plays';
}

/** A test's evidence as its events fold it (ui/round.ts); null until the test has said anything. */
function observed(t: TestState): Observed | null {
  const all = stops(t);
  if (!t.startup && !t.decode && t.status !== 'failed') return null;
  return {
    failure: t.status === 'failed' ? (t.reason ?? '') : null,
    picture: t.startup !== null && t.startup.firstFrameMs !== null && t.startup.firstFrameMs >= 0,
    audioBytes: t.decode?.audioBytes ?? null,
    videoBytes: t.decode?.videoBytes ?? null,
    failedJumps: all.filter((s) => s.kind === 'jump' && s.failed).length,
  };
}

/** A matrix file's name from its test page (`src=media/<file>`), or null. */
export const fileOfPage = (page: string): string | null =>
  new URL(page, 'http://lab/').searchParams.get('src')?.replace(/^media\//, '') ?? null;

export interface Row {
  file: string;
  verdict: Verdict;
  firstPictureMs: number | null;
  audioBytes: number | null;
  videoBytes: number | null;
  audioTracks: number | null;
  muted: boolean | null;
  // Why the test failed, when it did.
  why: string | null;
}

/** One row per test of a round that played matrix files, in run order; a test that said nothing is `not run`. */
export function rows(tests: TestState[]): Row[] {
  return tests.flatMap((t) => {
    const file = fileOfPage(t.page);
    if (file === null) return [];
    const o = observed(t);
    return [
      {
        file,
        verdict: o ? classify(o) : 'not run',
        firstPictureMs: o?.picture ? (t.startup?.firstFrameMs ?? null) : null,
        audioBytes: t.decode?.audioBytes ?? null,
        videoBytes: t.decode?.videoBytes ?? null,
        audioTracks: t.decode?.audioTracks ?? null,
        muted: t.decode?.muted ?? null,
        why: t.status === 'failed' ? t.reason : null,
      },
    ];
  });
}

const cell = (n: number | null) => (n === null ? '?' : n.toLocaleString('en-US'));

/** The rows as a Markdown table for docs/formats.md. */
export function markdownRows(rs: Row[]): string {
  const head =
    '| File | Verdict | First picture (ms) | Audio bytes | Video bytes | Audio tracks | Muted |\n|---|---|---|---|---|---|---|';
  const body = rs.map(
    (r) =>
      `| ${r.file} | ${r.verdict}${r.why ? ` (${r.why})` : ''} | ${cell(r.firstPictureMs)} | ${cell(r.audioBytes)} | ${cell(r.videoBytes)} | ${cell(r.audioTracks)} | ${r.muted === null ? '?' : r.muted ? 'yes' : 'no'} |`,
  );
  return [head, ...body].join('\n');
}
