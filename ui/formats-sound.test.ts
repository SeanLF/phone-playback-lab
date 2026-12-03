// Safari's media log as the sound evidence (#15): which lines make a player, its audio codecs and errors, and the word
// for each player. The grouping and the verdict are properties over generated logs; the examples are lines WebKit printed.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type LogEntry, type Player, playersFromLog, readMediaLog, soundByTest, soundVerdict } from './formats.ts';
import type { RoundState, TestState } from './round.ts';

const created = (el: string): LogEntry => ({ text: `HTMLMediaElement::HTMLMediaElement(${el})` });
const track = (el: string, codec: string): LogEntry => ({
  text: `HTMLMediaElement::addAudioTrack(${el}) id: 16, ${codec}`,
});
const decodeError = (el: string): LogEntry => ({
  text: `HTMLMediaElement::setNetworkState(${el}) new state = DecodeError, current state = NETWORK_LOADING`,
});

describe('playersFromLog', () => {
  it('reads the audio codecs and the errors of an element that called createMediaPlayer', () => {
    const log = [
      created('AAAA1111BBBB2222'),
      { text: 'HTMLMediaElement::createMediaPlayer(AAAA1111BBBB2222)' },
      track('AAAA1111BBBB2222', 'mp4a.40.2'),
      track('AAAA1111BBBB2222', 'ac-3'),
      decodeError('AAAA1111BBBB2222'),
      decodeError('AAAA1111BBBB2222'),
    ];
    const [p] = playersFromLog(log);
    expect(p?.element).toBe('AAAA1111BBBB2222');
    expect(p?.audioCodecs).toEqual(['mp4a.40.2', 'ac-3']);
    expect(p?.errors).toEqual(['DecodeError']);
  });

  it('does not count a track with no codec, nor the session manager (0) or the play call (DOM) as elements', () => {
    const log = [
      { text: 'HTMLMediaElement::createMediaPlayer(CCCC3333DDDD4444)' },
      track('CCCC3333DDDD4444', ''),
      { text: 'MediaSessionManageriOS::updateSessionState(0) setting category = None' },
      { text: 'HTMLMediaElement::play(CCCC3333DDDD4444) (DOM)' },
    ];
    const players = playersFromLog(log);
    expect(players.map((p) => p.element)).toEqual(['CCCC3333DDDD4444']);
    expect(players[0]?.audioCodecs).toEqual([]);
    expect(players[0]?.lines).toHaveLength(3);
  });

  it('leaves out elements that never called createMediaPlayer', () => {
    expect(playersFromLog([track('EEEE5555FFFF6666', 'opus')])).toEqual([]);
  });
});

describe('readMediaLog', () => {
  it('keeps the console entries of a Chrome-protocol capture, and nothing else', () => {
    const jsonl = [
      '{"method":"Runtime.executionContextCreated","params":{}}',
      '{"method":"Log.entryAdded","params":{"entry":{"text":"hello","level":"info"}}}',
      '{"result":{},"id":1}',
      '{"closed":true}',
    ].join('\n');
    expect(readMediaLog(jsonl)).toEqual([{ text: 'hello' }]);
  });
});

describe('soundVerdict', () => {
  const player = (audioCodecs: string[], errors: string[]): Player => ({
    element: 'AAAA1111BBBB2222',
    lines: [],
    audioCodecs,
    errors,
  });

  it('says sound for a codec-bearing track, and that the picture played when nothing failed', () => {
    expect(soundVerdict(player(['opus'], []), false)).toBe('sound');
    expect(soundVerdict(player([], []), false)).toBe('no sound track');
  });

  it('says fails for a decode or format error, whatever the track', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.array(fc.string(), { maxLength: 3 }), (failed, codecs) => {
        expect(soundVerdict(player(codecs, ['DecodeError']), failed)).toBe('fails');
      }),
    );
  });

  it('never says the picture played for a test that failed with no track', () => {
    expect(soundVerdict(player([], []), true)).toBe('fails');
  });
});

const MATRIX_PAGE = 'sws/index.html?seg=2&src=media/fmt-h264-aac.mkv&seeks=20,40';
const testOf = (status: TestState['status'], reason: string | null): TestState => ({
  test: `T-${status}`,
  page: MATRIX_PAGE,
  label: 'label',
  status,
  startedAt: null,
  endedAt: null,
  startup: null,
  decode: null,
  jumps: [],
  stepAt: {},
  reason,
});
const roundOf = (tests: TestState[], interrupted: TestState[] = []): RoundState => ({
  round: 'R',
  label: 'label',
  tests,
  interrupted,
});
const noTrack = (i: number): Player => ({ element: `ID${i}`, lines: [], audioCodecs: [], errors: [] });

describe('soundByTest', () => {
  it('matches players to tests by order, when the counts are equal and nothing was interrupted or not run', () => {
    fc.assert(
      fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }), (failed) => {
        const tests = failed.map((f) => testOf(f ? 'failed' : 'done', f ? 'page threw' : null));
        const players = failed.map(
          (_, i): Player => ({ element: `ID${i}`, lines: [], audioCodecs: i % 2 === 0 ? ['aac'] : [], errors: [] }),
        );
        const { sounds, note } = soundByTest(players, roundOf(tests));
        expect(note).toBeNull();
        expect(sounds).toEqual(players.map((p, i) => soundVerdict(p, failed[i] === true)));
      }),
    );
  });

  it('maps nothing and says why, when the counts differ', () => {
    const { sounds, note } = soundByTest([noTrack(0)], roundOf([testOf('done', null), testOf('failed', 'x')]));
    expect(sounds).toEqual([null, null]);
    expect(note).toContain('1 players and the round has 2 tests');
  });

  it('pairs nothing when a test was interrupted or not run, even with equal counts', () => {
    // An interrupted test's player stays in the log while its retry joins the end; a not-run test has no player.
    // Either shifts the order while the counts still agree, so the verdicts would be paired with the wrong tests.
    const retry = testOf('waiting', null);
    const fixtures = [
      roundOf([testOf('done', null), retry], [testOf('interrupted', 'screen off')]),
      roundOf([testOf('failed', 'Not run: runner never started it'), testOf('done', null)]),
    ];
    for (const round of fixtures) {
      const players = round.tests.map((_, i) => noTrack(i));
      const { sounds, note } = soundByTest(players, round);
      expect(sounds.every((s) => s === null)).toBe(true);
      expect(note).toContain('interrupted or not-run');
    }
  });

  it('for any round with an interrupted or not-run test, pairs no sound verdict', () => {
    const status = fc.constantFrom<TestState['status']>('waiting', 'running', 'done', 'failed');
    const reason = fc.option(
      fc.constantFrom('video 3 Media failed to decode', 'No result within 90 s', 'page threw', 'Not run: no slot'),
      { nil: null },
    );
    const test = fc.tuple(status, reason).map(([s, r]) => testOf(s, r));
    const interruptedTest = fc.constant(testOf('interrupted', 'screen off'));
    fc.assert(
      fc.property(
        fc.array(test, { maxLength: 10 }),
        fc.array(interruptedTest, { maxLength: 2 }),
        fc.integer({ min: 0, max: 10 }),
        (tests, interrupted, nPlayers) => {
          const round = roundOf(tests, interrupted);
          const notRun = tests.some((t) => t.status === 'failed' && (t.reason ?? '').startsWith('Not run:'));
          fc.pre(interrupted.length > 0 || notRun);
          const players = Array.from({ length: nPlayers }, (_, i) => noTrack(i));
          const { sounds } = soundByTest(players, round);
          expect(sounds.every((s) => s === null)).toBe(true);
        },
      ),
    );
  });
});

describe('playersFromLog grouping', () => {
  const IDS = ['AAAA1111', 'BBBB2222CCCC', 'DDDD3333EEEE4444'];
  const entry = fc.oneof(
    fc.constant({ text: 'Failed to load resource: the server responded with a status of 500 ()' }),
    fc.constant({ text: 'MediaSessionManageriOS::updateSessionState(0) setting category' }),
    fc
      .tuple(fc.constantFrom(...IDS), fc.constantFrom('createMediaPlayer', 'addAudioTrack', 'play', 'DecodeError'))
      .map(([el, what]) => ({
        text:
          what === 'addAudioTrack'
            ? `HTMLMediaElement::addAudioTrack(${el}) id: 2, opus`
            : `HTMLMediaElement::${what}(${el}) x`,
      })),
  );

  it('puts every line with a created element in exactly one player, in log order; no others', () => {
    fc.assert(
      fc.property(fc.array(entry, { maxLength: 60 }), (log: LogEntry[]) => {
        const players = playersFromLog(log);
        const createdIds = new Set(
          log.filter((e) => e.text.includes('createMediaPlayer(')).map((e) => /\(([0-9A-F]{8,})\)/.exec(e.text)?.[1]),
        );
        // Players: one per created element, in order of first line.
        expect(players.map((p) => p.element)).toEqual(
          [...new Set(log.map((e) => /\(([0-9A-F]{8,})\)/.exec(e.text)?.[1]).filter((x): x is string => !!x))].filter(
            (x) => createdIds.has(x),
          ),
        );
        // Each player's lines are exactly the log's lines naming it, in order: no line twice, none lost.
        for (const p of players) {
          const expected = log.map((e) => e.text).filter((t) => /\(([0-9A-F]{8,})\)/.exec(t)?.[1] === p.element);
          expect(p.lines).toEqual(expected);
        }
      }),
    );
  });
});
