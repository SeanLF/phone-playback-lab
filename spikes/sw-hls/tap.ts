// Logs every byte-range request the Service Worker sends to the Mac: who asked, offset, length, time to first byte,
// total time, and how much arrived. RangeSource calls the global fetch, so wrapping it here sees all of them.
declare const self: ServiceWorkerGlobalScope;

let tag = 'open';
/** Name the requests started from now on (e.g. "pre 12" for a prefetch, "seg 12" for reads during a build). */
export const tagRequests = (t: string): void => {
  tag = t;
};

const mb = (n: number) => (n / 1e6).toFixed(2);

// Recent prefetches. An on-demand read inside one that was aborted (and no live one) comes from a build abandoned by
// a jump: after its prefetch is cancelled, RangeSource fetches the rest on demand. Such reads are labelled
// "abandoned" instead of with the tag of whichever build runs now.
const prefetches: { off: number; end: number; signal: AbortSignal }[] = [];
const inside = (off: number, live: boolean) =>
  prefetches.some((p) => p.off <= off && off < p.end && p.signal.aborted !== live);

function classify(off: number, len: number, signal: AbortSignal | null | undefined) {
  if (!signal) return { who: inside(off, false) && !inside(off, true) ? 'abandoned' : tag, kind: 'on-demand' };
  prefetches.push({ off, end: off + len, signal });
  if (prefetches.length > 32) prefetches.shift();
  return { who: tag, kind: 'prefetch' };
}

// A byte range's offset and length. A suffix range (the file's last bytes, early.ts) starts where the server's
// Content-Range says: 0 until it answers.
function rangeOf(range: string): { off: number; len: number; suffix: boolean } | null {
  const m = /^bytes=(\d+)-(\d+)$/.exec(range);
  if (m) return { off: Number(m[1]), len: Number(m[2]) - Number(m[1]) + 1, suffix: false };
  const tail = /^bytes=-(\d+)$/.exec(range);
  return tail ? { off: 0, len: Number(tail[1]), suffix: true } : null;
}

export function tapRangeRequests(log: (m: string) => void): void {
  const inner = self.fetch.bind(self);
  self.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const asked = rangeOf(new Headers(init?.headers).get('range') ?? '');
    if (!asked) return inner(input, init);
    let { off } = asked;
    const { len, suffix } = asked;
    const { who, kind } = suffix ? { who: tag, kind: 'prefetch' } : classify(off, len, init?.signal);
    const ts = performance.now();
    let got = 0;
    let ttfb = -1;
    let ended = false;
    const end = (how: string) => {
      if (ended) return;
      ended = true;
      const at = Math.round(performance.now() - ts);
      log(`in ${who} ${kind} off=${off} len=${mb(len)}MB got=${mb(got)}MB ttfb=${ttfb}ms ${at}ms ${how}`);
    };
    let res: Response;
    try {
      res = await inner(input, init);
    } catch (e) {
      end(`failed ${(e as Error).name}`);
      throw e;
    }
    ttfb = Math.round(performance.now() - ts);
    if (suffix) off = Number(/^bytes (\d+)-/.exec(res.headers.get('Content-Range') ?? '')?.[1] ?? 0);
    if (!res.body) return res;
    const reader = res.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            end('ok');
            c.close();
            return;
          }
          got += value.byteLength;
          c.enqueue(value);
        } catch (e) {
          end(`aborted ${(e as Error).name}`);
          c.error(e);
        }
      },
      cancel(reason) {
        // RangeSource cancels once it holds every byte it asked for.
        end(got >= len ? 'ok' : 'cancelled');
        return reader.cancel(reason);
      },
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}
