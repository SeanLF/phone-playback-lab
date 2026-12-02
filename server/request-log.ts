// The Mac's side of every video request: one 'request' event each (ui/events.ts), so a round's log shows when a
// byte range arrived, when the simulated link let it through, when its first byte left and how it ended, next to
// what the page measured. Cheap: a counter, a few clock reads and one pass-through stream per request.
import type { LabEvent } from '../ui/events.ts';

type RequestEvent = Extract<LabEvent, { type: 'request' }>;
type End = RequestEvent['end'];

const TEST = /^[\w.-]{1,64}$/;
const rOf = (url: string): string | null => {
  try {
    return new URL(url, 'http://lab/').searchParams.get('r');
  } catch {
    return null;
  }
};

// The test a request belongs to: ?r on its own URL (the players put it on the media URL: their requests come from
// a worker, whose Referer is the worker script), else ?r on the page that sent it (Referer).
export function testOf(url: string, referer: string | undefined): string | undefined {
  const r = rOf(url) ?? (referer ? rOf(referer) : null);
  return r && TEST.test(r) ? r : undefined;
}

export interface Timer {
  /** The simulated link's wait is over. */
  delayed(): void;
  /** The response: its status, body (null: none) and length. Returns the body to send, timed. */
  respond(status: number, body: ReadableStream<Uint8Array> | null, length: number): ReadableStream<Uint8Array> | null;
}

// Starts timing one request; the event goes to `record` once, when the response ends, fails or is dropped.
export function timeRequest(
  record: (e: LabEvent) => void,
  req: { id: number; url: string; path: string; range: string | undefined; referer: string | undefined },
  signal: AbortSignal,
): Timer {
  const arrived = Date.now();
  const t0 = performance.now();
  const since = () => Math.round(performance.now() - t0);
  const test = testOf(req.url, req.referer);
  let delayedMs = -1;
  let status = 0;
  let firstByteMs: number | null = null;
  let bytes = 0;
  let over = false;
  const finish = (end: End) => {
    if (over) return;
    over = true;
    record({
      type: 'request',
      id: req.id,
      ...(test ? { test } : {}),
      path: req.path.slice(0, 300),
      range: req.range?.slice(0, 100) ?? null,
      status,
      arrived,
      delayedMs,
      firstByteMs,
      endMs: since(),
      end,
      bytes,
    });
  };
  // The connection closed or the body was cancelled. playsvideo's RangeSource cancels as soon as it holds every byte
  // it asked for, so once the last byte is out that is a complete response; before, the page gave up.
  let length = -1;
  const dropped = () => finish(length >= 0 && bytes >= length ? 'ok' : 'aborted');
  signal.addEventListener('abort', dropped, { once: true });
  return {
    delayed: () => {
      delayedMs = since();
    },
    respond(code, body, size) {
      status = code;
      length = size;
      if (!body) {
        finish('ok');
        return null;
      }
      const reader = body.getReader();
      return new ReadableStream<Uint8Array>({
        async pull(c) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              finish('ok');
              c.close();
              return;
            }
            firstByteMs ??= since();
            bytes += value.byteLength;
            c.enqueue(value);
          } catch (e) {
            finish('failed');
            c.error(e);
          }
        },
        cancel(reason) {
          dropped();
          return reader.cancel(reason);
        },
      });
    },
  };
}
