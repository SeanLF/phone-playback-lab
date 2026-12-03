// Real worker and default media. Every response is gated; rounds are dependency waves, not arrival times.
// This models request order, not Safari's first-picture time or the simulated link's bandwidth cap.
import { existsSync } from 'node:fs';
import { setImmediate as tick } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { readMkvCues } from './mkv-cues.ts';
import { startFile } from './sw-node.ts';

const FILE = process.env['DIFF_FILE'] ?? 'www/media/long-h264-eac3.mkv';
const MIB = 1 << 20;
const BASE = '/sws/v/2/media/file.mkv/';
const OPTIONS = { best: '', early: '&index=early', pre0: '&pre0=1', both: '&index=early&pre0=1' };
const idOf = (text: string) => /\?play=([^&"\s]+)/.exec(text)?.[1] ?? '';

interface Scenario {
  name: string;
  waves: string[][][];
  pending: string[];
  one: string[];
  two: string[];
  trips: number[];
}

async function checkStartup(s: Scenario, extra1: string, extra2: string): Promise<void> {
  const held = new Map<string, () => void>();
  const driver = startFile(
    FILE,
    (r, signal) =>
      new Promise<void>((resolve, reject) => {
        held.set(r.range, resolve);
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
  const wait = async (ranges: string[]) => {
    await expect.poll(() => [...held.keys()].sort(), { interval: 1 }).toEqual([...ranges].sort());
  };
  const release = (ranges: string[]) => {
    for (const range of ranges) {
      const go = held.get(range);
      expect(go, range).toBeDefined();
      held.delete(range);
      go?.();
    }
  };
  let playlistDone = false;
  const query = OPTIONS[s.name as keyof typeof OPTIONS];
  const opening = driver.ask(`${BASE}index.m3u8?exact=1&tail=exact&fresh=1${query}`).then(async (r) => {
    const text = await r.text();
    playlistDone = true;
    return text;
  });
  for (const wave of s.waves) {
    await wait(wave[0] as string[]);
    expect(playlistDone).toBe(false);
    release(wave[1] as string[]);
  }
  const id = idOf(await opening);
  expect(id).not.toBe('');
  const child = async (name: string) =>
    new Uint8Array(await (await driver.ask(`${BASE}${name}?play=${id}`)).arrayBuffer());
  const zero = await Promise.all([child('init.mp4'), child('seg-0.m4s')]);
  expect(zero.every((b) => b.length > 0)).toBe(true);
  // Segment 0 completed with these responses held. They cannot contribute to its depth.
  await wait(s.pending);
  const segment = async (n: number, ranges: string[]) => {
    let done = false;
    const read = child(`seg-${n}.m4s`).then((b) => {
      done = true;
      return b;
    });
    if (ranges.length) {
      await tick();
      expect(done).toBe(false);
    }
    release(ranges);
    expect((await read).length).toBeGreaterThan(0);
  };
  await segment(1, s.one);
  await segment(2, s.two);
  // Later prefetches cannot inflate the startup counts either.
  await wait([extra1, extra2]);
  const expected = [...s.waves.flatMap((w) => w[1] as string[]), ...s.one, ...s.two, extra1, extra2];
  expect(driver.requests.map((r) => r.range).sort()).toEqual(expected.sort());
  console.log(
    `${s.name}: trips to seg 0/1/2 ${s.trips.join('/')}; ranges ${driver.requests.map((r) => r.range).join(', ')}`,
  );
  release([extra1, extra2]);
}

describe.skipIf(!existsSync(FILE))('gated startup on the default test file', () => {
  it.each(['suffix', 'pre0'])('cancels a pending %s when opening fails', async (kind) => {
    let pending: AbortSignal | null | undefined;
    const driver = startFile(FILE, async (r, signal) => {
      const speculative = kind === 'suffix' ? r.range.startsWith('bytes=-') : r.range === `bytes=${MIB}-${2 * MIB - 1}`;
      if (speculative) {
        pending = signal;
        return new Promise<void>((_, reject) =>
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true }),
        );
      }
      if (kind === 'suffix' || !r.range.startsWith('bytes=0-')) throw new Error('opening read failed');
    });
    await expect(
      driver.ask(`${BASE}index.m3u8?fresh=1&tail=exact&${kind === 'suffix' ? 'index=early' : 'pre0=1'}`),
    ).rejects.toThrow('HTTP 500');
    expect(pending?.aborted).toBe(true);
  });

  it('asserts ranges per wave and proves what holds segments 0, 1 and 2', async () => {
    const mkv = await readMkvCues(FILE);
    const last = mkv.cues.at(-1)?.offset as number;
    const end = mkv.cues[3]?.offset as number;
    expect(mkv.cues[1]?.offset).toBeLessThan(MIB);
    expect(mkv.cues[2]?.offset).toBeLessThan(2 * MIB);
    expect(end).toBeGreaterThan(2 * MIB);
    const header = `bytes=0-${MIB - 1}`,
      suffix = `bytes=-${MIB}`;
    const index = `bytes=${mkv.size - (64 << 10)}-${mkv.size - 1}`;
    const cluster = `bytes=${last}-${mkv.size - (64 << 10) - 1}`;
    const ahead = `bytes=${MIB}-${2 * MIB - 1}`;
    const full = `bytes=${MIB}-${end - 1}`,
      rest = `bytes=${2 * MIB}-${end - 1}`;
    const extra1 = `bytes=${end}-${(mkv.cues[4]?.offset as number) - 1}`;
    const extra2 = `bytes=${mkv.cues[4]?.offset}-${(mkv.cues[5]?.offset as number) - 1}`;
    const table: Record<string, number[]> = {};
    const scenarios = [
      {
        name: 'best',
        waves: [
          [[header], [header]],
          [[index], [index]],
          [[cluster], [cluster]],
        ],
        pending: [full],
        one: [full],
        two: [],
        trips: [3, 4, 4],
      },
      {
        name: 'early',
        waves: [
          [
            [header, suffix],
            [header, suffix],
          ],
        ],
        pending: [full],
        one: [full],
        two: [],
        trips: [1, 2, 2],
      },
      {
        name: 'pre0',
        waves: [
          [[header], [header]],
          [[ahead, index], [index]],
          [[ahead, cluster], [cluster]],
        ],
        pending: [ahead, rest],
        one: [ahead],
        two: [rest],
        trips: [3, 3, 4],
      },
      {
        name: 'both',
        waves: [
          [
            [header, suffix],
            [header, suffix],
          ],
        ],
        pending: [ahead, rest],
        one: [ahead],
        two: [rest],
        trips: [1, 2, 2],
      },
    ];
    for (const scenario of scenarios) {
      await checkStartup(scenario, extra1, extra2);
      table[scenario.name] = scenario.trips;
    }
    expect(table).toEqual({ best: [3, 4, 4], early: [1, 2, 2], pre0: [3, 3, 4], both: [1, 2, 2] });
  }, 30_000);

  it('isolates overlapping plays without fresh and carries ids through master, init and media URLs', async () => {
    const driver = startFile(FILE);
    const master = await (await driver.ask(`${BASE}master.m3u8?fresh=1&exact=1&tail=exact&index=early&r=first`)).text();
    const mediaUrl = master.split('\n').find((s) => s.startsWith('index.m3u8')) as string;
    const first = await (await driver.ask(BASE + mediaUrl)).text();
    const id1 = idOf(first);
    expect(id1).toBe(idOf(master));
    const count = driver.requests.length;
    const second = await (await driver.ask(`${BASE}index.m3u8?exact=1&tail=exact&r=second`)).text();
    const id2 = idOf(second);
    expect(id2).not.toBe(id1);
    expect(driver.requests.length).toBeGreaterThan(count);
    for (const [id, test] of [
      [id1, 'first'],
      [id2, 'second'],
    ]) {
      for (const child of ['init.mp4', 'seg-1.m4s']) {
        expect((await driver.ask(`${BASE}${child}?play=${id}`)).ok).toBe(true);
        expect(driver.log.some((line) => line.includes(`req ${child} test=${test}`))).toBe(true);
      }
    }
    const ids = [...first.matchAll(/(?:init\.mp4|seg-\d+\.m4s)\?play=([^&"\s]+)/g)];
    expect(ids.length).toBeGreaterThan(1);
    expect(ids.every((m) => m[1] === id1)).toBe(true);
  }, 30_000);
});
