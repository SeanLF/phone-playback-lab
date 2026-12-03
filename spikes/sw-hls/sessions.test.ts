import { expect, it, vi } from 'vitest';
import { Plays } from './sessions.ts';

const live = () => ({
  window: new AbortController(),
  demux: { dispose: vi.fn() },
  init: Promise.resolve(new Uint8Array()),
});

it('aborts a failed open immediately and permits a new attempt', async () => {
  const plays = new Plays<ReturnType<typeof live>>();
  let signal: AbortSignal | undefined;
  await expect(
    plays.get('a', async (controller) => {
      signal = controller.signal;
      throw new Error('header failed');
    }),
  ).rejects.toThrow('header failed');
  expect(signal?.aborted).toBe(true);
  expect(await plays.get('a', async () => live())).toHaveProperty('init');
  plays.clear();
});

it('aborts an opening play on eviction before open resolves', async () => {
  const plays = new Plays<ReturnType<typeof live>>();
  let signal: AbortSignal | undefined;
  let release = (_: ReturnType<typeof live>) => {};
  const opening = plays.get('a', (controller) => {
    signal = controller.signal;
    return new Promise((resolve) => {
      release = resolve;
    });
  });
  await Promise.resolve();
  plays.clear();
  expect(signal?.aborted).toBe(true);
  const s = live();
  release(s);
  await opening;
  expect(s.window.signal.aborted).toBe(true);
  expect(s.demux.dispose).toHaveBeenCalledOnce();
});

it('aborts startup prefetches when segment 0 fails after open', async () => {
  const plays = new Plays<ReturnType<typeof live>>();
  let signal: AbortSignal | undefined;
  const s = live();
  let fail = (_: Error) => {};
  s.init = new Promise((_, reject) => {
    fail = reject;
  });
  await plays.get('a', async (controller) => {
    signal = controller.signal;
    return s;
  });
  fail(new Error('segment failed'));
  await vi.waitFor(() => expect(signal?.aborted).toBe(true));
  expect(s.window.signal.aborted).toBe(true);
});

it('bounds retained plays and aborts the oldest on capacity eviction', async () => {
  const plays = new Plays<ReturnType<typeof live>>();
  const signals: AbortSignal[] = [];
  for (let n = 0; n < 9; n++)
    await plays.get(String(n), async (c) => {
      signals.push(c.signal);
      return live();
    });
  expect(signals.map((s) => s.aborted)).toEqual([true, ...Array(8).fill(false)]);
  await expect(plays.get('0')).rejects.toThrow('unknown play');
  plays.clear();
});
