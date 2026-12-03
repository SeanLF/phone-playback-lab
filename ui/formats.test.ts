import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { LabEvent } from './events.ts';
import {
  AUDIO_CODECS,
  classify,
  fileOfPage,
  formatPage,
  formats,
  markdownRows,
  matrixPages,
  type Observed,
  rows,
  VIDEO_CODECS,
} from './formats.ts';
import { reduce } from './round.ts';

const seen: Observed = { failure: null, picture: true, failedJumps: 0 };

describe('classify', () => {
  it('plays: a picture and a sound track, every jump resumed', () => {
    expect(classify(seen, true)).toBe('plays');
  });
  it('picture only: the picture came and there is no sound track', () => {
    expect(classify(seen, false)).toBe('picture only');
  });
  it('hangs with no first picture, sound or not', () => {
    expect(classify({ ...seen, picture: false }, true)).toBe('hangs');
    expect(classify({ ...seen, picture: false }, false)).toBe('hangs');
  });
  it('hangs when a jump never resumed after a picture with sound, and says picture only without sound', () => {
    expect(classify({ ...seen, failedJumps: 1 }, true)).toBe('hangs');
    expect(classify({ ...seen, failedJumps: 1 }, false)).toBe('picture only');
  });
  it('fails on the video error, whatever the sound', () => {
    expect(classify({ ...seen, failure: 'video 3 Media failed to decode' }, true)).toBe('fails');
  });
  it('hangs on the runner timeout and is not run when the runner never started it, whatever the evidence', () => {
    expect(classify({ ...seen, failure: 'No result within 90 s.' }, true)).toBe('hangs');
    expect(classify({ ...seen, failure: 'Not run: the phone went away' }, true)).toBe('not run');
  });
  it('lets the evidence decide when the page threw for some other reason', () => {
    expect(classify({ ...seen, failure: 'TypeError: x is undefined', failedJumps: 2 }, true)).toBe('hangs');
    expect(classify({ ...seen, failure: 'TypeError: x is undefined' }, false)).toBe('picture only');
  });
});

describe('classify, over reasons and evidence', () => {
  const evidence = fc.record({
    picture: fc.boolean(),
    sound: fc.boolean(),
    failedJumps: fc.nat({ max: 4 }),
  });
  const suffix = fc.string({ maxLength: 40 });
  const other = fc.string({ maxLength: 60 }).filter((r) => !/^(video |No result within|Not run:)/.test(r));
  it("the lab's own reasons decide by their prefix alone", () => {
    fc.assert(
      fc.property(evidence, suffix, (e, x) => {
        const { sound, ...o } = e;
        expect(classify({ ...o, failure: `video ${x}` }, sound)).toBe('fails');
        expect(classify({ ...o, failure: `No result within ${x}` }, sound)).toBe('hangs');
        expect(classify({ ...o, failure: `Not run: ${x}` }, sound)).toBe('not run');
      }),
    );
  });
  it('any other reason gives the verdict the evidence gives alone', () => {
    fc.assert(
      fc.property(evidence, other, (e, why) => {
        const { sound, ...o } = e;
        expect(classify({ ...o, failure: why }, sound)).toBe(classify({ ...o, failure: null }, sound));
      }),
    );
  });
  it('plays needs a picture, a sound track and no failed jump, and nothing else gives it', () => {
    fc.assert(
      fc.property(evidence, fc.option(other, { nil: null }), (e, why) => {
        const { sound, ...o } = e;
        expect(classify({ ...o, failure: why }, sound) === 'plays').toBe(o.picture && sound && o.failedJumps === 0);
      }),
    );
  });
  it('is never a word outside the five', () => {
    fc.assert(
      fc.property(evidence, fc.option(other, { nil: null }), (e, why) => {
        const { sound, ...o } = e;
        expect(['plays', 'picture only', 'fails', 'hangs', 'not run']).toContain(
          classify({ ...o, failure: why }, sound),
        );
      }),
    );
  });
});

describe('the matrix', () => {
  it('has each video codec with AAC and each audio codec with H.264, H.264 + AAC once', () => {
    const mkv = formats('mkv');
    expect(mkv).toHaveLength(VIDEO_CODECS.length + AUDIO_CODECS.length - 1);
    expect(mkv.filter((f) => f.audio === 'aac').map((f) => f.video)).toEqual([...VIDEO_CODECS]);
    expect(mkv.filter((f) => f.video === 'h264').map((f) => f.audio)).toEqual([...AUDIO_CODECS]);
    expect(new Set(mkv.map((f) => f.file)).size).toBe(mkv.length);
  });
  it('leaves out of MP4 only what MP4 cannot carry', () => {
    const missing = formats('mkv').filter(
      (m) => !formats('mp4').some((f) => f.file === m.file.replace('.mkv', '.mp4')),
    );
    expect(missing.map((f) => f.audio)).toEqual(['vorbis']);
  });
  it('sends Matroska through the worker and MP4 straight to the video element, each with two jumps in a 60 s clip', () => {
    const [mkv] = formats('mkv');
    const [mp4] = formats('mp4');
    expect(formatPage(mkv as never)).toBe(
      'sws/index.html?seg=2&exact=1&tail=exact&index=early&src=media/fmt-h264-aac.mkv&seeks=20,40',
    );
    expect(formatPage(mp4 as never)).toBe('direct/index.html?src=media/fmt-h264-aac.mp4&seeks=20,40');
    expect(matrixPages()).toHaveLength(formats('mkv').length + formats('mp4').length);
  });
});

describe('rows', () => {
  const pages = matrixPages();
  const events: LabEvent[] = [
    {
      type: 'plan',
      round: 'r',
      label: 'R',
      tests: pages.slice(0, 4).map((page, i) => ({ test: `t${i}`, page, label: '' })),
    },
    { type: 'test-start', test: 't0' },
    { type: 'startup', test: 't0', arm: 'x', firstFrameMs: 800, clock: 'presented', duration: 60, jumps: [20, 40] },
    { type: 'decode', test: 't0', arm: 'x', audioTracks: 1, muted: true, atSec: 2.6 },
    { type: 'test-done', test: 't0' },
    { type: 'test-start', test: 't1' },
    { type: 'startup', test: 't1', arm: 'x', firstFrameMs: 900, clock: 'presented', duration: 60, jumps: [] },
    { type: 'decode', test: 't1', arm: 'x', audioTracks: 0, muted: true, atSec: 2.6 },
    { type: 'test-start', test: 't2' },
    { type: 'test-failed', test: 't2', reason: 'video 4 not supported' },
  ];
  const round = events.reduce(reduce, null);

  it('names each test by its file and gives it one verdict, a test that said nothing is not run', () => {
    expect(rows(round?.tests ?? []).map((r) => [r.file, r.verdict])).toEqual([
      ['fmt-h264-aac.mkv', 'hangs'], // t0 made no jumps: its two expected jumps never reported
      ['fmt-hevc-aac.mkv', 'picture only'],
      ['fmt-av1-aac.mkv', 'fails'],
      ['fmt-vp9-aac.mkv', 'not run'],
    ]);
  });
  it('takes the sound from the audio track count unless the media log gives it', () => {
    expect(rows(round?.tests ?? []).map((r) => r.sound)).toEqual([
      'audio track count',
      'audio track count',
      'audio track count',
      'audio track count',
    ]);
    const withLog = rows(round?.tests ?? [], ['sound', null, null, null]);
    expect(withLog.map((r) => [r.verdict, r.sound])).toEqual([
      ['hangs', "Safari's media log"],
      ['picture only', 'audio track count'],
      ['fails', 'audio track count'],
      ['not run', 'audio track count'],
    ]);
    expect(rows(round?.tests ?? [], ['sound', 'sound'])[1]?.verdict).toBe('plays');
  });
  it('writes Markdown rows with the failure reason and ? for what was not measured', () => {
    const md = markdownRows(rows(round?.tests ?? []));
    expect(md).toContain('| fmt-av1-aac.mkv | fails (video 4 not supported) | audio track count | ? | ? | ? |');
    expect(md).toContain('| fmt-hevc-aac.mkv | picture only | audio track count | 900 | 0 | yes |');
  });
  it('knows a file from its page, and a page without one has none', () => {
    expect(fileOfPage('direct/index.html?src=media/fmt-h264-aac.mp4&seeks=20,40')).toBe('fmt-h264-aac.mp4');
    expect(fileOfPage('sws/index.html?seg=2')).toBeNull();
  });
});
