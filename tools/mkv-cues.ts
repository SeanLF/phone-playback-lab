// Reads what the HLS Service Worker reads from an MKV to plan its segments: the duration, the video track's
// keyframe cues (time, cluster position) and the file size. A small EBML reader over a file handle: the
// header elements at the front, then the Cues wherever the SeekHead says they are.
import { type FileHandle, open } from 'node:fs/promises';

const ID = {
  crc32: 0xbf,
  void: 0xec,
  segment: 0x18538067,
  seekHead: 0x114d9b74,
  seekId: 0x53ab,
  seekPosition: 0x53ac,
  info: 0x1549a966,
  timestampScale: 0x2ad7b1,
  duration: 0x4489,
  tracks: 0x1654ae6b,
  trackNumber: 0xd7,
  trackType: 0x83,
  cues: 0x1c53bb6b,
  cueTime: 0xb3,
  cueTrackPositions: 0xb7,
  cueTrack: 0xf7,
  cueClusterPosition: 0xf1,
  cluster: 0x1f43b675,
} as const;

interface Element {
  id: number;
  /** Absolute offsets of the element's header, its data and its end. */
  at: number;
  start: number;
  end: number;
  /** The data, cut short at the end of what was read. */
  data: Uint8Array;
}

export interface MkvCues {
  size: number;
  durationSec: number;
  /** Absolute file offset of the first Cluster. */
  firstCluster: number;
  /** Video keyframe cues in time order: time (s) and absolute offset of the Cluster holding the keyframe. */
  cues: { sec: number; offset: number }[];
}

// A variable-length integer at `at`: its value and length. IDs keep their marker bits; sizes drop them.
function vint(b: Uint8Array, at: number, keepMarker: boolean): [number, number] {
  const first = b[at] ?? 0;
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8) throw new Error(`bad EBML length at ${at}`);
  let v = keepMarker ? first : first & (0xff >> len);
  for (let i = 1; i < len; i++) v = v * 256 + (b[at + i] ?? 0);
  return [v, len];
}

const uint = (b: Uint8Array) => b.reduce((v, x) => v * 256 + x, 0);
const float = (b: Uint8Array) => {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return b.byteLength === 4 ? view.getFloat32(0) : view.getFloat64(0);
};

// The elements in `b`, which starts at absolute offset `base`. Skip global CRC-32 and Void payloads.
function* children(b: Uint8Array, base: number): Generator<Element> {
  for (let at = 0; at < b.byteLength; ) {
    const [id, idLen] = vint(b, at, true);
    const [size, sizeLen] = vint(b, at + idLen, false);
    const start = at + idLen + sizeLen;
    const end = start + size;
    if (id !== ID.crc32 && id !== ID.void)
      yield { id, at: base + at, start: base + start, end: base + end, data: b.subarray(start, end) };
    at = end;
  }
}

// The first child of each id, as an unsigned integer.
function uints(e: Element): Map<number, number> {
  const out = new Map<number, number>();
  for (const c of children(e.data, e.start)) if (!out.has(c.id)) out.set(c.id, uint(c.data));
  return out;
}

async function read(fh: FileHandle, at: number, length: number): Promise<Uint8Array> {
  const b = new Uint8Array(length);
  const { bytesRead } = await fh.read(b, 0, length, at);
  return b.subarray(0, bytesRead);
}

interface Front {
  segmentStart: number;
  scale: number;
  duration: number;
  videoTrack: number;
  cuesAt: number;
  firstCluster: number;
}

// What each level-1 element before the first Cluster says about the file.
const NOTES: Record<number, (f: Front, e: Element) => void> = {
  [ID.seekHead]: (f, e) => {
    for (const s of children(e.data, e.start)) {
      const v = uints(s);
      if (v.get(ID.seekId) === ID.cues) f.cuesAt = f.segmentStart + (v.get(ID.seekPosition) ?? 0);
    }
  },
  [ID.info]: (f, e) => {
    for (const c of children(e.data, e.start)) {
      if (c.id === ID.timestampScale) f.scale = uint(c.data);
      if (c.id === ID.duration) f.duration = float(c.data);
    }
  },
  [ID.tracks]: (f, e) => {
    for (const t of children(e.data, e.start)) {
      const v = uints(t);
      if (v.get(ID.trackType) === 1 && !f.videoTrack) f.videoTrack = v.get(ID.trackNumber) ?? 0;
    }
  },
};
const note = (f: Front, e: Element) => NOTES[e.id]?.(f, e);

// The header elements at the front of the file, up to the first Cluster.
function front(head: Uint8Array): Front {
  const seg = [...children(head.subarray(0, 64), 0)].find((e) => e.id === ID.segment);
  if (!seg) throw new Error('no Segment element');
  const f: Front = { segmentStart: seg.start, scale: 1e6, duration: 0, videoTrack: 0, cuesAt: 0, firstCluster: 0 };
  for (const e of children(head.subarray(seg.start), seg.start)) {
    if (e.id === ID.cluster) {
      f.firstCluster = e.at;
      break;
    }
    note(f, e);
  }
  if (!f.cuesAt || !f.videoTrack || !f.firstCluster) throw new Error('no Cues, video track or Cluster found');
  return f;
}

// The cue points of the video track: time (s) and the absolute offset of the Cluster.
function videoCues(cues: Element, f: Front): MkvCues['cues'] {
  const out: MkvCues['cues'] = [];
  for (const p of children(cues.data, cues.start)) {
    const time = uints(p).get(ID.cueTime) ?? 0;
    for (const c of children(p.data, p.start)) {
      if (c.id !== ID.cueTrackPositions) continue;
      const v = uints(c);
      if (v.get(ID.cueTrack) === f.videoTrack)
        out.push({ sec: (time * f.scale) / 1e9, offset: f.segmentStart + (v.get(ID.cueClusterPosition) ?? 0) });
    }
  }
  return out;
}

export async function readMkvCues(path: string): Promise<MkvCues> {
  const fh = await open(path, 'r');
  try {
    const size = (await fh.stat()).size;
    const f = front(await read(fh, 0, Math.min(size, 1 << 20)));
    const [head] = children(await read(fh, f.cuesAt, 12), f.cuesAt);
    if (head?.id !== ID.cues) throw new Error(`no Cues element at ${f.cuesAt}`);
    const cues = { ...head, data: await read(fh, head.start, head.end - head.start) };
    return { size, durationSec: (f.duration * f.scale) / 1e9, firstCluster: f.firstCluster, cues: videoCues(cues, f) };
  } finally {
    await fh.close();
  }
}
