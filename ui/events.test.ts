import { describe, expect, it } from 'vitest';
import { parseEvent, readStored } from './events.ts';

describe('request', () => {
  const ok = {
    type: 'request',
    id: 3,
    test: 't1-abc',
    path: '/film.mkv',
    range: 'bytes=0-1048575',
    status: 206,
    arrived: 1_764_700_000_000,
    delayedMs: 312,
    firstByteMs: 315,
    endMs: 900,
    end: 'ok',
    bytes: 1_048_576,
  };
  it('takes a timed media request, with or without a test, range or first byte', () => {
    expect(parseEvent(ok)).toEqual({ ok: true, event: ok });
    const { test: _, ...anon } = ok;
    expect(parseEvent({ ...anon, range: null, firstByteMs: null, end: 'aborted', bytes: 0 }).ok).toBe(true);
  });
  it('refuses unknown endings, id 0, negative or fractional byte counts and odd test ids', () => {
    for (const bad of [{ end: 'closed' }, { id: 0 }, { bytes: -1 }, { bytes: 1.5 }, { test: '../x' }])
      expect(parseEvent({ ...ok, ...bad }).ok).toBe(false);
  });
});

describe('step-start', () => {
  it('takes the load and numbered jumps, with how long ago the timer started', () => {
    expect(parseEvent({ type: 'step-start', test: 't1', step: 'load' })).toEqual({
      ok: true,
      event: { type: 'step-start', test: 't1', step: 'load' },
    });
    expect(parseEvent({ type: 'step-start', test: 't1', step: 'jump', jump: 3, agoMs: 12 }).ok).toBe(true);
  });
  it('refuses unknown steps, jump 0, fractional jumps and negative ages', () => {
    for (const bad of [
      { step: 'seek' },
      { step: 'jump', jump: 0 },
      { step: 'jump', jump: 1.5 },
      { step: 'load', agoMs: -1 },
      { step: 'load', test: '../x' },
    ])
      expect(parseEvent({ type: 'step-start', test: 't1', ...bad }).ok).toBe(false);
  });
  it('reads back from the event log beside older events', () => {
    const text = [
      JSON.stringify({ type: 'test-start', test: 't1', at: '2026-12-02T18:00:00.000Z' }),
      JSON.stringify({ type: 'step-start', test: 't1', step: 'load', agoMs: 4, at: '2026-12-02T18:00:04.000Z' }),
    ].join('\n');
    expect(readStored(text).map((e) => e.type)).toEqual(['test-start', 'step-start']);
  });
});

describe('decode', () => {
  const ok = {
    type: 'decode',
    test: 't1',
    arm: 'x',
    audioTracks: 1,
    muted: true,
    atSec: 2.6,
  };
  it('takes the audio track count, null where the browser does not say', () => {
    expect(parseEvent(ok)).toEqual({ ok: true, event: ok });
    expect(parseEvent({ ...ok, audioTracks: null }).ok).toBe(true);
  });
  it('refuses a negative or fractional track count and a missing muted flag', () => {
    for (const bad of [{ audioTracks: -1 }, { audioTracks: 1.5 }, { muted: undefined }])
      expect(parseEvent({ ...ok, ...bad }).ok).toBe(false);
  });
});
