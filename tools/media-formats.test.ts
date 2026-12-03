import { describe, expect, it } from 'vitest';
import { formats } from '../ui/formats.ts';
import { FORMAT_VARIANTS } from './media-formats.ts';

const ENCODER = { h264: 'libx264', hevc: 'libx265', av1: 'libsvtav1', vp9: 'libvpx-vp9' };
const AUDIO_ENCODER = {
  aac: 'aac',
  ac3: 'ac3',
  eac3: 'eac3',
  opus: 'libopus',
  vorbis: 'vorbis',
  flac: 'flac',
  dts: 'dca',
  truehd: 'truehd',
};

describe('the matrix recipes', () => {
  const all = [...formats('mkv'), ...formats('mp4')];
  it('encode every matrix file, once, as a 60 s clip of one source', () => {
    expect(FORMAT_VARIANTS.map((v) => v.file)).toEqual(all.map((f) => f.file));
    for (const v of FORMAT_VARIANTS) expect([v.from, v.clipSec]).toEqual([['tos'], 60]);
  });
  it("use the encoder each file's name says, and tag HEVC hvc1 only in MP4", () => {
    for (const f of all) {
      const args = FORMAT_VARIANTS.find((v) => v.file === f.file)?.args.join(' ') ?? '';
      expect(args).toContain(`-c:v ${ENCODER[f.video]}`);
      expect(args).toContain(`-c:a ${AUDIO_ENCODER[f.audio]}`);
      expect(args.includes('-tag:v hvc1')).toBe(f.container === 'mp4' && f.video === 'hevc');
    }
  });
});
