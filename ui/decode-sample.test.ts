import { describe, expect, it } from 'vitest';
import { decodeOnce, decodeSample } from './decode-sample.ts';

describe('decodeSample', () => {
  it('reads the audio track count and the muted flag, and rounds the time to the millisecond', () => {
    expect(decodeSample({ audioTracks: { length: 1 }, muted: true, currentTime: 2.6004 })).toEqual({
      audioTracks: 1,
      muted: true,
      atSec: 2.6,
    });
  });
  it('reports a track count the browser does not give as null, not as zero', () => {
    expect(decodeSample({ muted: false, currentTime: 0 })).toEqual({ audioTracks: null, muted: false, atSec: 0 });
  });
  it('refuses a track count that is not a count', () => {
    expect(decodeSample({ audioTracks: { length: -1 }, muted: true, currentTime: 1 }).audioTracks).toBeNull();
    expect(decodeSample({ audioTracks: { length: Number.NaN }, muted: true, currentTime: 1 }).audioTracks).toBeNull();
  });
});

describe('decodeOnce', () => {
  it('sends the first sample only', async () => {
    const sent: unknown[] = [];
    const v = { muted: true, currentTime: 1, audioTracks: { length: 1 } };
    const once = decodeOnce(v, (e) => sent.push(e));
    once.take();
    v.audioTracks.length = 2;
    once.take();
    await once.takeIfMissed(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'decode', audioTracks: 1 });
  });
  it('takes one after a wait when none was taken', async () => {
    const sent: unknown[] = [];
    await decodeOnce({ muted: true, currentTime: 0 }, (e) => sent.push(e)).takeIfMissed(1);
    expect(sent).toHaveLength(1);
  });
});
