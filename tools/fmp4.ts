// A small fragmented-MP4 reader: the tracks an init segment declares, and every sample a media segment carries
// (decode and presentation time, duration, size, sync flag, a hash of its bytes). Enough to compare two segments
// sample by sample without decoding them.
import { createHash } from 'node:crypto';

export interface Track {
  id: number;
  kind: 'video' | 'audio' | 'other';
  timescale: number;
  /** Hash of the sample description (stsd: codec and its configuration), which is what decoding depends on. */
  config: string;
  /** Ticks the edit list moves presentation back by (0 without one): a sample shows at pts - edit. */
  edit: number;
}

export interface Sample {
  kind: Track['kind'];
  /** Decode and presentation time, in the track's timescale (ticks). */
  dts: number;
  pts: number;
  duration: number;
  size: number;
  key: boolean;
  /** SHA-1 of the sample's bytes, first 12 hex digits. */
  hash: string;
}

interface Box {
  type: string;
  /** Offsets in the buffer: the box's start, its payload's start, its end. */
  at: number;
  body: number;
  end: number;
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const hash = (b: Uint8Array) => createHash('sha1').update(b).digest('hex').slice(0, 12);

function* boxes(b: Uint8Array, from = 0, to = b.byteLength): Generator<Box> {
  const v = view(b);
  for (let at = from; at + 8 <= to; ) {
    let size = v.getUint32(at);
    const type = String.fromCharCode(...b.subarray(at + 4, at + 8));
    let body = at + 8;
    if (size === 1) {
      size = Number(v.getBigUint64(at + 8));
      body += 8;
    } else if (size === 0) size = to - at;
    if (size < 8) throw new Error(`bad box size ${size} at ${at}`);
    yield { type, at, body, end: Math.min(to, at + size) };
    at += size;
  }
}

const children = (b: Uint8Array, parent: Box, type: string) =>
  [...boxes(b, parent.body, parent.end)].filter((x) => x.type === type);
const child = (b: Uint8Array, parent: Box | undefined, type: string) => parent && children(b, parent, type)[0];
/** A full box's field after creation and modification times (track ID, timescale), for either version. */
const afterTimes = (b: Uint8Array, box: Box) => view(b).getUint32(box.body + (b[box.body] === 1 ? 20 : 12));

const KINDS: Record<string, Track['kind']> = { vide: 'video', soun: 'audio' };

function zeroTimes(b: Uint8Array, box: Box): void {
  const version = b[box.body];
  if (version !== 0 && version !== 1) throw new Error(`unsupported ${box.type} version ${version}`);
  const start = box.body + 4,
    end = start + (version === 1 ? 16 : 8);
  if (end > box.end) throw new Error(`short ${box.type}`);
  b.fill(0, start, end);
}

/** Full init bytes with only mvhd/tkhd/mdhd creation and modification times zeroed, for versions 0 and 1. */
export function normalizedInit(b: Uint8Array): Uint8Array {
  const out = Uint8Array.from(b);
  const walk = (from: number, to: number): void => {
    for (const box of boxes(out, from, to)) {
      if (['moov', 'trak', 'mdia'].includes(box.type)) walk(box.body, box.end);
      if (!['mvhd', 'tkhd', 'mdhd'].includes(box.type)) continue;
      zeroTimes(out, box);
    }
  };
  walk(0, out.length);
  return out;
}

/** The tracks an init segment (ftyp + moov) declares. */
export function readInit(b: Uint8Array): Track[] {
  const moov = [...boxes(b)].find((x) => x.type === 'moov');
  const mvhd = child(b, moov, 'mvhd');
  if (!moov || !mvhd) throw new Error('no moov in init segment');
  return children(b, moov, 'trak').map((trak) => readTrak(b, trak, afterTimes(b, mvhd)));
}

function readTrak(b: Uint8Array, trak: Box, movieTimescale: number): Track {
  const tkhd = child(b, trak, 'tkhd');
  const mdia = child(b, trak, 'mdia');
  const mdhd = child(b, mdia, 'mdhd');
  const hdlr = child(b, mdia, 'hdlr');
  const stsd = child(b, child(b, child(b, mdia, 'minf'), 'stbl'), 'stsd');
  if (!tkhd || !mdhd || !hdlr || !stsd) throw new Error('trak without tkhd, mdhd, hdlr or stsd');
  const timescale = afterTimes(b, mdhd);
  const elst = child(b, child(b, trak, 'edts'), 'elst');
  return {
    id: afterTimes(b, tkhd),
    kind: KINDS[String.fromCharCode(...b.subarray(hdlr.body + 8, hdlr.body + 12))] ?? 'other',
    timescale,
    config: hash(b.subarray(stsd.body, stsd.end)),
    edit: elst ? editShift(b, elst, timescale / movieTimescale) : 0,
  };
}

// What an edit list moves presentation back by, in track ticks: the first media edit's start, less any empty
// edits (durations in the movie's timescale, `ratio` converts them) before it.
function editShift(b: Uint8Array, elst: Box, ratio: number): number {
  const v = view(b);
  const wide = b[elst.body] === 1;
  let empty = 0;
  for (let i = 0, at = elst.body + 8; i < v.getUint32(elst.body + 4); i++, at += wide ? 20 : 12) {
    const duration = wide ? Number(v.getBigUint64(at)) : v.getUint32(at);
    const mediaTime = wide ? Number(v.getBigInt64(at + 8)) : v.getInt32(at + 4);
    if (mediaTime >= 0) return mediaTime - Math.round(empty * ratio);
    empty += duration;
  }
  return 0;
}

// Optional 32-bit fields stored one after another from `at`: each one present advances the position.
function fields(v: DataView, at: number) {
  let pos = at;
  return (present: number, signed = false): number | undefined => {
    if (!present) return undefined;
    const x = signed ? v.getInt32(pos) : v.getUint32(pos);
    pos += 4;
    return x;
  };
}

/** Every sample of a media segment (one or more moof + mdat pairs), in the order they are stored. */
export function readSegment(b: Uint8Array, tracks: Track[]): Sample[] {
  const out: Sample[] = [];
  for (const moof of boxes(b))
    if (moof.type === 'moof')
      for (const traf of children(b, moof, 'traf')) out.push(...readTraf(b, moof, traf, tracks));
  return out;
}

interface Defaults {
  kind: Track['kind'];
  base: number;
  dts: number;
  duration: number;
  size: number;
  flags: number;
}

function readTraf(b: Uint8Array, moof: Box, traf: Box, tracks: Track[]): Sample[] {
  const v = view(b);
  const tfhd = child(b, traf, 'tfhd');
  const tfdt = child(b, traf, 'tfdt');
  if (!tfhd || !tfdt) throw new Error('traf without tfhd or tfdt');
  const f = v.getUint32(tfhd.body) & 0xffffff;
  const next = fields(v, tfhd.body + (f & 0x1 ? 16 : 8));
  next(f & 0x2); // sample description index
  const d: Defaults = {
    kind: tracks.find((t) => t.id === v.getUint32(tfhd.body + 4))?.kind ?? 'other',
    // default-base-is-moof, which is also the rule for the first traf when no base offset is given
    base: f & 0x1 ? Number(v.getBigUint64(tfhd.body + 8)) : moof.at,
    dts: b[tfdt.body] === 1 ? Number(v.getBigUint64(tfdt.body + 4)) : v.getUint32(tfdt.body + 4),
    duration: next(f & 0x8) ?? 0,
    size: next(f & 0x10) ?? 0,
    flags: next(f & 0x20) ?? 0,
  };
  const out: Sample[] = [];
  for (const trun of children(b, traf, 'trun')) {
    const samples = readTrun(b, trun, d);
    d.dts = samples.reduce((t, s) => t + s.duration, d.dts);
    out.push(...samples);
  }
  return out;
}

function readTrun(b: Uint8Array, trun: Box, d: Defaults): Sample[] {
  const v = view(b);
  const tf = v.getUint32(trun.body) & 0xffffff;
  const field = fields(v, trun.body + 8);
  let data = d.base + (field(tf & 0x1, true) ?? 0);
  const firstFlags = field(tf & 0x4);
  let dts = d.dts;
  const out: Sample[] = [];
  for (let i = 0; i < v.getUint32(trun.body + 4); i++) {
    const duration = field(tf & 0x100) ?? d.duration;
    const size = field(tf & 0x200) ?? d.size;
    const flags = field(tf & 0x400) ?? d.flags;
    const cto = field(tf & 0x800, b[trun.body] === 1) ?? 0;
    const sync = !(((i === 0 ? (firstFlags ?? flags) : flags) >> 16) & 1);
    out.push({
      kind: d.kind,
      dts,
      pts: dts + cto,
      duration,
      size,
      key: sync,
      hash: hash(b.subarray(data, data + size)),
    });
    dts += duration;
    data += size;
  }
  return out;
}
