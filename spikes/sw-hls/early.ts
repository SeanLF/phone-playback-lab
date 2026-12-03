// Startup reads that don't wait their turn (issue #10). Opening a Matroska file reads the header (RangeSource's
// first 1 MiB), then, one round trip after another, the end of the file (Cues and Tags, then the last Cluster, which
// mediabunny reads for the duration), then the first segments' bytes past that MiB (on the default test file,
// segment 0 lies inside the header's MiB; segments 1 and 2 don't). Two options start some of those reads earlier:
//   - tail (?index=early): with the header request, a second one for the file's last bytes (a suffix range, so the
//     file's size need not be known yet). Reads that land inside it are served from it.
//   - ahead (?pre0=1): as soon as the header has arrived, the bytes right after it (where the first Cluster runs
//     on), so the first segments' bytes are on their way while the end of the file is read.
// Neither changes what is read, only when it is fetched; anything outside them goes through RangeSource as before.
import { demuxSource } from '@psv/pipeline/demux.js';
import { RangeSource } from '@psv/pipeline/range-source.js';

/** RangeSource's first request, which also learns the file's size. */
const HEADER_BYTES = 1 << 20;
// ?index=early: the file's end fetched with the header. On the default test file the reads there span 635 KB (the
// last Cluster, read for the duration, then Cues and Tags); a larger index or last Cluster falls back to RangeSource.
const EARLY_TAIL = 1 << 20;
// ?pre0=1: bytes fetched right after the header. Assumes the first Cluster starts inside the header's MiB (true of
// the default test file, whose segment 0 lies inside it too); with it, the first 2 MiB are on their way.
const EARLY_AHEAD = 1 << 20;

/**
 * Opens `url` as demuxUrlRanged does, with the early reads asked for. demuxSource takes playsvideo's own Source
 * type; its adapter calls only _retrieveSize, _read and _dispose, which a RangeSource (a mediabunny Source) has.
 */
export async function demuxEarly(
  url: string,
  o: { tail: boolean; pre0: boolean; tailMin: number | undefined; signal: AbortSignal; tag: (t: string) => void },
) {
  const early = { tail: o.tail ? EARLY_TAIL : 0, ahead: o.pre0 ? EARLY_AHEAD : 0, signal: o.signal, tag: o.tag };
  const source: RangeSource = new EarlySource(url, early, o.tailMin);
  return { demux: await demuxSource(source as unknown as Parameters<typeof demuxSource>[0]), source };
}

interface Early {
  /** Bytes at the end of the file to fetch alongside the header; 0 for none. */
  tail: number;
  /** Bytes after the header to fetch once it has arrived; 0 for none. */
  ahead: number;
  /** Cancels all startup and on-demand fetches when this play ends. */
  signal: AbortSignal;
  /** Names the requests started from now on (tap.ts). */
  tag: (t: string) => void;
}

type Tail = { start: number; total: number; bytes: Uint8Array };
type Read = { bytes: Uint8Array; view: DataView; offset: number };

export class EarlySource extends RangeSource {
  private readonly early: Early;
  private readonly fileUrl: string;
  private sized: Promise<number> | null = null;
  private fileSize = 0;
  private tailBytes: Promise<Tail | null> | null = null;
  // The suffix's value once it has settled (null if it failed), and whether any read has already given up waiting.
  private tail: Tail | null = null;
  private tailSettled = false;
  private tailLate = false;

  constructor(url: string, early: Early, tailMin?: number) {
    // RangeSource forwards its first argument to fetch unchanged. Its declaration only accepts string,
    // but fetch accepts Request too; carrying the lifetime here also cancels its header/on-demand reads.
    super(new Request(url, { signal: early.signal }) as unknown as string, undefined, tailMin);
    this.fileUrl = url;
    this.early = early;
  }

  // Once per source: demuxSource's adapter calls it directly, then sw.ts asks this source for its size again.
  override _retrieveSize(): Promise<number> {
    this.sized ??= (async () => {
      if (this.early.tail > 0) {
        this.tailBytes = this.fetchTail(this.early.tail);
        void this.tailBytes.then((t) => {
          this.tail = t;
          this.tailSettled = true;
        });
      }
      this.fileSize = await super._retrieveSize();
      if (this.early.ahead > 0 && this.fileSize > HEADER_BYTES) {
        this.early.tag('pre0');
        this.prefetch(HEADER_BYTES, HEADER_BYTES + this.early.ahead, this.early.signal);
        this.early.tag('open');
      }
      return this.fileSize;
    })();
    return this.sized;
  }

  override async _read(start: number, end: number): Promise<Read> {
    this.early.signal.throwIfAborted();
    if (Math.min(end, this.fileSize) <= Math.min(HEADER_BYTES, this.fileSize)) return super._read(start, end);
    if (this.tailBytes && this.fileSize > 0 && start >= this.fileSize - this.early.tail) {
      let tail = this.tail;
      if (!this.tailSettled && !this.tailLate) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        // Only the first read to wait pays the bound; after one timeout, later reads go straight to RangeSource
        // unless the suffix has arrived by then. A slow suffix can still satisfy those reads once it lands.
        tail = await Promise.race([
          this.tailBytes,
          new Promise<null>((resolve) => {
            timer = setTimeout(() => {
              this.tailLate = true;
              resolve(null);
            }, 500);
          }),
        ]).finally(() => clearTimeout(timer));
        this.early.signal.throwIfAborted();
      }
      if (
        tail &&
        tail.total === this.fileSize &&
        tail.start <= start &&
        Math.min(end, this.fileSize) <= tail.start + tail.bytes.length
      ) {
        const { bytes } = tail;
        return { bytes, view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), offset: tail.start };
      }
    }
    return super._read(start, end);
  }

  // The last `n` bytes, with where they start; null if the server answers otherwise (reads then go to RangeSource).
  private async fetchTail(n: number): Promise<{ start: number; total: number; bytes: Uint8Array } | null> {
    try {
      const res = await fetch(this.fileUrl, {
        headers: { Range: `bytes=-${n}` },
        signal: this.early.signal,
      });
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('Content-Range') ?? '');
      if (res.status !== 206 || !m) return null;
      const [start, end, total] = m.slice(1).map(Number) as [number, number, number];
      if (
        ![start, end, total].every(Number.isSafeInteger) ||
        start < 0 ||
        end < start ||
        end !== total - 1 ||
        start !== Math.max(0, total - n)
      )
        return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      return bytes.length === end - start + 1 ? { start, total, bytes } : null;
    } catch {
      return null;
    }
  }
}
