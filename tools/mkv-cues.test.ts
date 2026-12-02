import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readMkvCues } from './mkv-cues.ts';

const run = promisify(execFile);
const cueCount = 742;
const clusterId = Buffer.from('1f43b675', 'hex');
let dir: string;
let file: string;
let bytes: Buffer;
let expected: { sec: number; offset: number }[];

function firstChild(start: number): number {
  expect(start).toBeGreaterThanOrEqual(0);
  const sizeAt = start + 4; // SeekHead, Tracks and Cues have four-byte IDs.
  // The leading marker bit in the size gives the width of the size field.
  const sizeWidth = 8 - Math.floor(Math.log2(bytes.readUInt8(sizeAt)));
  return sizeAt + sizeWidth;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mkv-cues-'));
  file = join(dir, 'cues.mkv');
  await run('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x48:rate=50'],
    ...['-frames:v', String(cueCount * 2), '-c:v', 'libx264', '-g', '2', '-sc_threshold', '0', '-bf', '0'],
    ...['-fflags', '+bitexact', '-metadata', 'title=Test video', '-cluster_time_limit', '1', file],
  ]);
  bytes = await readFile(file);
  const { stdout } = await run('ffprobe', [
    ...['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,pos,flags'],
    ...['-of', 'csv=p=0', file],
  ]);
  expected = stdout
    .split('\n')
    .map((line) => line.split(','))
    .filter(([, , flags]) => flags?.startsWith('K'))
    .map(([time, pos]) => ({
      sec: Number(time),
      // The 1 ms limit puts each 20 ms packet in its own Cluster. ffprobe's position is inside the block.
      offset: bytes.lastIndexOf(clusterId, Number(pos)),
    }));
  expect(expected).toHaveLength(cueCount);
  expect(new Set(expected.map((cue) => cue.offset)).size).toBe(cueCount);
}, 15_000);

afterAll(() => rm(dir, { recursive: true, force: true }));

it('reads all 742 video cues from a Matroska file with ffmpeg’s default CRC-32 elements', async () => {
  // SeekHead also contains copies of the Tracks and Cues IDs in its Seek entries.
  const masters = {
    SeekHead: bytes.indexOf('114d9b74', 0, 'hex'),
    Tracks: bytes.lastIndexOf(Buffer.from('1654ae6b', 'hex'), expected[0]?.offset),
    Cues: bytes.indexOf(Buffer.from('1c53bb6b', 'hex'), expected.at(-1)?.offset),
  };
  for (const [name, start] of Object.entries(masters)) {
    const at = firstChild(start);
    expect(bytes.subarray(at, at + 2).toString('hex'), `${name} first child ID and size`).toBe('bf84');
  }
  expect((await readMkvCues(file)).cues).toEqual(expected);
});

it('skips Void with opaque data inside SeekHead', async () => {
  const padded = Buffer.from(bytes);
  // Replace SeekHead's CRC with an equal-sized Void so every SeekPosition and Cluster offset stays valid.
  padded.set(Buffer.from('ec8400000000', 'hex'), firstChild(bytes.indexOf('114d9b74', 0, 'hex')));
  const path = join(dir, 'void.mkv');
  await writeFile(path, padded);
  expect((await readMkvCues(path)).cues).toEqual(expected);
});
