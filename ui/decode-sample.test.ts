import { describe, expect, it } from 'vitest';
import { decodeOnce, decodeSample } from './decode-sample.ts';

describe('decodeSample', () => {
  it("reads Safari's counters and the audio track count", () => {
    expect(
      decodeSample({
        webkitAudioDecodedByteCount: 1234,
        webkitVideoDecodedByteCount: 99,
        audioTracks: { length: 1 },
        muted: true,
        currentTime: 2.6004,
      }),
    ).toEqual({ audioBytes: 1234, videoBytes: 99, audioTracks: 1, muted: true, atSec: 2.6 });
  });
  it('reports a counter the browser lacks as null, not as zero', () => {
    expect(decodeSample({ muted: false, currentTime: 0 })).toEqual({
      audioBytes: null,
      videoBytes: null,
      audioTracks: null,
      muted: false,
      atSec: 0,
    });
  });
  it('refuses numbers that are not byte counts', () => {
    const s = decodeSample({
      webkitAudioDecodedByteCount: -1,
      webkitVideoDecodedByteCount: Number.NaN,
      muted: true,
      currentTime: 1,
    });
    expect([s.audioBytes, s.videoBytes]).toEqual([null, null]);
  });
});

describe('decodeOnce', () => {
  it('sends the first sample only', async () => {
    const sent: unknown[] = [];
    const v = { muted: true, currentTime: 1, webkitAudioDecodedByteCount: 5 };
    const once = decodeOnce(v, (e) => sent.push(e));
    once.take();
    v.webkitAudioDecodedByteCount = 9;
    once.take();
    await once.takeIfMissed(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'decode', audioBytes: 5 });
  });
  it('takes one after a wait when none was taken', async () => {
    const sent: unknown[] = [];
    await decodeOnce({ muted: true, currentTime: 0 }, (e) => sent.push(e)).takeIfMissed(1);
    expect(sent).toHaveLength(1);
  });
});
