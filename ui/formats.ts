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

/** The rows as a Markdown table for docs/formats.md; `sounds`, one per row, adds Safari's sound column. */
export function markdownRows(rs: Row[], sounds?: (SoundVerdict | null)[]): string {
  const head = ['File', 'Verdict', 'First picture (ms)', 'Audio bytes', 'Video bytes', 'Audio tracks', 'Muted'];
  if (sounds) head.push("Sound (Safari's player)");
  const lines = [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`];
  rs.forEach((r, i) => {
    const cells = [
      r.file,
      `${r.verdict}${r.why ? ` (${r.why})` : ''}`,
      cell(r.firstPictureMs),
      cell(r.audioBytes),
      cell(r.videoBytes),
      cell(r.audioTracks),
      r.muted === null ? '?' : r.muted ? 'yes' : 'no',
    ];
    if (sounds) cells.push(sounds[i] ?? '?');
    lines.push(`| ${cells.join(' | ')} |`);
  });
  return lines.join('\n');
}

// Safari's own media log (tools/media-log.ts): the evidence of sound on the iPhone, where no decoded-byte counter
// exists. WebKit prints one console line per event; an element's lines name it by its id in parentheses.
export interface LogEntry {
  text: string;
}

export interface Player {
  // The element's id as WebKit prints it (e.g. 2F2049FC0D7EC548).
  element: string;
  // Every line that names the element, in log order.
  lines: string[];
  // The codec of each audio track the element added, in order. A track with no codec is not counted.
  audioCodecs: string[];
  // The decode or format errors the element logged (DecodeError, FormatError, not supported), each once.
  errors: string[];
}

// 'sound': an audio track with a codec. 'no sound track': none, and the picture played. 'fails': decode or format
// error, or a failed test with no audio track (no picture to say it played).
export type SoundVerdict = 'sound' | 'no sound track' | 'fails';

// The element id is the first parenthesised hex id of 8 or more digits: (0) and (DOM) name the session manager and
// the play call, not an element.
const ELEMENT = /\(([0-9A-F]{8,})\)/;
const AUDIO_TRACK = /addAudioTrack\([0-9A-F]+\) id: \d+, ?(.*)$/;
const ERROR = /DecodeError|FormatError|not supported/g;

/** The console entries of a media log file (tools/media-log.ts writes one Chrome-protocol message per line). */
export function readMediaLog(jsonl: string): LogEntry[] {
  return jsonl
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      const m = JSON.parse(line) as { method?: string; params?: { entry?: { text?: unknown } } };
      const text = m.params?.entry?.text;
      return m.method === 'Log.entryAdded' && typeof text === 'string' ? [{ text }] : [];
    });
}

/**
 * The players in a log: each element that called createMediaPlayer, in order of its first line. Every line with an
 * element id lands in exactly one player, in log order; lines without one are in none.
 */
export function playersFromLog(entries: LogEntry[]): Player[] {
  const lines = new Map<string, string[]>();
  for (const { text } of entries) {
    const element = ELEMENT.exec(text)?.[1];
    if (element === undefined) continue;
    const mine = lines.get(element);
    if (mine) mine.push(text);
    else lines.set(element, [text]);
  }
  return [...lines]
    .filter(([, ls]) => ls.some((t) => t.includes('createMediaPlayer(')))
    .map(([element, ls]) => ({
      element,
      lines: ls,
      audioCodecs: ls.flatMap((t) => AUDIO_TRACK.exec(t)?.[1]?.trim() || []),
      errors: [...new Set(ls.flatMap((t) => t.match(ERROR) ?? []))],
    }));
}

/** One test's sound, from its player's log and whether the test failed. */
export function soundVerdict(p: Player, testFailed: boolean): SoundVerdict {
  if (p.errors.length > 0) return 'fails';
  if (p.audioCodecs.length > 0) return 'sound';
  return testFailed ? 'fails' : 'no sound track';
}

/**
 * One verdict per test, players matched to tests by order (one player per test). If the counts differ, nothing is
 * matched: every verdict is null and the note says why.
 */
export function soundByTest(
  players: Player[],
  failed: boolean[],
): { sounds: (SoundVerdict | null)[]; note: string | null } {
  if (players.length !== failed.length) {
    return {
      sounds: failed.map(() => null),
      note: `The media log has ${players.length} players and the round has ${failed.length} tests, so no sound column.`,
    };
  }
  return { sounds: players.map((p, i) => soundVerdict(p, failed[i] === true)), note: null };
}
