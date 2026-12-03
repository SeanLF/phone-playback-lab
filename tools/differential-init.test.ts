import { describe, expect, it } from 'vitest';
import { initDifference } from './differential.ts';

const box = (type: string, ...parts: Uint8Array[]) => {
  const data = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length + 8);
  head.write(type, 4);
  return Buffer.concat([head, data]);
};
const body = (b: Buffer, type: string) => b.indexOf(type) + 4;

function fixture(version: number): Buffer {
  const extra = version === 1 ? 12 : 0;
  const mvhd = Buffer.alloc(100 + extra),
    tkhd = Buffer.alloc(84 + extra),
    mdhd = Buffer.alloc(24 + extra);
  for (const b of [mvhd, tkhd, mdhd]) b[0] = version;
  const afterTimes = version === 1 ? 20 : 12;
  mvhd.writeUInt32BE(1000, afterTimes);
  tkhd.writeUInt32BE(1, afterTimes);
  mdhd.writeUInt32BE(90000, afterTimes);
  const hdlr = Buffer.alloc(12);
  hdlr.write('vide', 8);
  return box(
    'moov',
    box('mvhd', mvhd),
    box(
      'trak',
      box('tkhd', tkhd),
      box('mdia', box('mdhd', mdhd), box('hdlr', hdlr), box('minf', box('stbl', box('stsd', Buffer.alloc(8))))),
    ),
    box('mvex', box('trex', Buffer.alloc(24))),
  );
}

describe.each([0, 1])('full init comparison, version %i', (version) => {
  it.each([
    'movie timescale',
    'movie duration',
    'track duration',
    'media duration',
    'width',
    'height',
    'trex description',
    'trex duration',
    'trex size',
    'trex flags',
  ])('detects %s while ignoring only timestamps', (field) => {
    const original = fixture(version);
    const times = Buffer.from(original);
    for (const type of ['mvhd', 'tkhd', 'mdhd']) {
      const start = body(times, type) + 4;
      times.fill(0xab, start, start + (version === 1 ? 16 : 8));
    }
    expect(initDifference(original, times)).toBeNull();
    const wide = version === 1 ? 8 : 0;
    const fields: Record<string, [string, number]> = {
      'movie timescale': ['mvhd', 12 + wide],
      'movie duration': ['mvhd', 16 + wide],
      'track duration': ['tkhd', 20 + wide],
      'media duration': ['mdhd', 16 + wide],
      width: ['tkhd', 76 + (version === 1 ? 12 : 0)],
      height: ['tkhd', 80 + (version === 1 ? 12 : 0)],
      'trex description': ['trex', 8],
      'trex duration': ['trex', 12],
      'trex size': ['trex', 16],
      'trex flags': ['trex', 20],
    };
    const [type, offset] = fields[field] as [string, number];
    const at = body(times, type) + offset;
    times[at] = (times[at] as number) ^ 1;
    expect(initDifference(original, times)).not.toBeNull();
    expect(original).toEqual(fixture(version));
  });
});
