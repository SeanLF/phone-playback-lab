// The format matrix (#15): which files a round plays to learn what the iPhone does with each codec, and how a
// test's evidence becomes one word. Pure: no DOM. tools/media-formats.ts encodes the files, tools/formats-round.ts
// starts the round and docs/formats.md holds the table.
import type { RoundState, TestState } from './round.ts';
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

export type Verdict = 'plays' | 'picture only' | 'fails' | 'hangs' | 'not run';

export interface Observed {
  // Why the test failed (its test-failed reason), or null when it did not. Only some reasons say anything about the
  // file: see classify.
  failure: string | null;
  // A first picture reached the screen (the startup's frame callback fired).
  picture: boolean;
  // Jumps that never showed a picture or never resumed.
  failedJumps: number;
}

/**
 * One word for a test. `sound` says a sound track is there (Safari's media log when given, else the audio track
 * count: see rows). The reasons the lab writes: "video N …" (the video element's error, ui/sws.ts) is `fails`;
 * "No result within …" (the runner's timeout) is `hangs`; "Not run: …" (the runner never started it) is `not run`.
 * Any other reason (the page threw) says nothing about the file, so the evidence decides. No picture is `hangs`.
 * A picture without a sound track is `picture only`; with one it is `plays`, unless a jump failed after it (`hangs`).
 */
export function classify(o: Observed, sound: boolean): Verdict {
  if (o.failure?.startsWith('Not run:')) return 'not run';
  if (o.failure?.startsWith('video ')) return 'fails';
  if (o.failure?.startsWith('No result within')) return 'hangs';
  if (!o.picture) return 'hangs';
  if (!sound) return 'picture only';
  return o.failedJumps > 0 ? 'hangs' : 'plays';
}

/** A test's evidence as its events fold it (ui/round.ts); null until the test has said anything. */
function observed(t: TestState): Observed | null {
  const all = stops(t);
  if (!t.startup && !t.decode && t.status !== 'failed') return null;
  return {
    failure: t.status === 'failed' ? (t.reason ?? '') : null,
    picture: t.startup !== null && t.startup.firstFrameMs !== null && t.startup.firstFrameMs >= 0,
    failedJumps: all.filter((s) => s.kind === 'jump' && s.failed).length,
  };
}

/** A matrix file's name from its test page (`src=media/<file>`), or null. */
export const fileOfPage = (page: string): string | null =>
  new URL(page, 'http://lab/').searchParams.get('src')?.replace(/^media\//, '') ?? null;

/** The tests of a round that played matrix files, in run order, each with its file. */
function matrixTests(tests: TestState[]): { test: TestState; file: string }[] {
  return tests.flatMap((test) => {
    const file = fileOfPage(test.page);
    return file === null ? [] : [{ test, file }];
  });
}

// Where a row's sound verdict came from: Safari's media log, or the audio track count.
type SoundSource = "Safari's media log" | 'audio track count';

export interface Row {
  file: string;
  verdict: Verdict;
  sound: SoundSource;
  firstPictureMs: number | null;
  audioTracks: number | null;
  muted: boolean | null;
  // Why the test failed, when it did.
  why: string | null;
}

/**
 * One row per test of a round that played matrix files, in run order; a test that said nothing is `not run`.
 * `media`, one per matrix test (soundByTest), is the sound from Safari's media log; a null entry, or none given,
 * takes the audio track count.
 */
export function rows(tests: TestState[], media: (SoundVerdict | null)[] = []): Row[] {
  return matrixTests(tests).map(({ test: t, file }, i) => {
    const o = observed(t);
    const fromLog = media[i] ?? null;
    const sound = fromLog !== null ? fromLog === 'sound' : (t.decode?.audioTracks ?? 0) > 0;
    return {
      file,
      verdict: o ? classify(o, sound) : 'not run',
      sound: fromLog !== null ? "Safari's media log" : 'audio track count',
      firstPictureMs: o?.picture ? (t.startup?.firstFrameMs ?? null) : null,
      audioTracks: t.decode?.audioTracks ?? null,
      muted: t.decode?.muted ?? null,
      why: t.status === 'failed' ? t.reason : null,
    };
  });
}

const cell = (n: number | null) => (n === null ? '?' : n.toLocaleString('en-US'));

/** The rows as a Markdown table for docs/formats.md. */
export function markdownRows(rs: Row[]): string {
  const head = ['File', 'Verdict', 'Sound evidence', 'First picture (ms)', 'Audio tracks', 'Muted'];
  const lines = [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`];
  for (const r of rs) {
    const cells = [
      r.file,
      `${r.verdict}${r.why ? ` (${r.why})` : ''}`,
      r.sound,
      cell(r.firstPictureMs),
      cell(r.audioTracks),
      r.muted === null ? '?' : r.muted ? 'yes' : 'no',
    ];
    lines.push(`| ${cells.join(' | ')} |`);
  }
  return lines.join('\n');
}

// Safari's own media log (tools/media-log.ts): the evidence of sound on the iPhone, which exposes no decoded-audio
// counter. WebKit prints one console line per event; an element's lines name it by its id in parentheses.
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
 * One verdict per matrix test, players matched to tests by order (one player per test). Nothing is matched when the
 * order can shift without the counts showing it: an interrupted test (its retry moves to the end, its player stays
 * mid-log) or a `Not run:` test (no player at all) can cancel out. Likewise nothing is matched when the counts differ.
 * Either way every verdict is null and the note says why.
 */
export function soundByTest(
  players: Player[],
  round: RoundState,
): { sounds: (SoundVerdict | null)[]; note: string | null } {
  const tests = matrixTests(round.tests).map((m) => m.test);
  const unmatched = (note: string) => ({ sounds: tests.map(() => null), note });
  const notRun = round.tests.some((t) => t.status === 'failed' && (t.reason ?? '').startsWith('Not run:'));
  if (round.interrupted.length > 0 || notRun)
    return unmatched(
      "The round has an interrupted or not-run test, so the media log's players cannot be matched to tests: no sound column.",
    );
  if (players.length !== tests.length)
    return unmatched(
      `The media log has ${players.length} players and the round has ${tests.length} tests, so no sound column.`,
    );
  return {
    sounds: players.map((p, i) => soundVerdict(p, tests[i]?.status === 'failed')),
    note: null,
  };
}
