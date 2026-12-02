// Responses for the Service Worker: whole bodies (with Range support) and streamed segment bodies.

export function respond(body: Uint8Array | string, type: string, req: Request): Response {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get('range') ?? '');
  if (m) {
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), bytes.length - 1) : bytes.length - 1;
    return new Response(bytes.slice(start, end + 1), {
      status: 206,
      headers: {
        'Content-Type': type,
        'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
        'Content-Length': String(end - start + 1),
      },
    });
  }
  // Segments come from the muxer and playlists from TextEncoder: always plain ArrayBuffers, never shared memory.
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: { 'Content-Type': type, 'Content-Length': String(bytes.length) },
  });
}

/**
 * A body written as `produce` hands out fragments; if it hands out none (a segment built ahead), the finished
 * bytes go out in one piece. `done` gets the time to the first part, the total time and the part count.
 */
export function streamBody(
  produce: (emit: (part: Uint8Array) => void) => Promise<Uint8Array>,
  done: (firstMs: number, totalMs: number, parts: number) => void,
): Response {
  const ts = performance.now();
  let first = -1;
  let parts = 0;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      const emit = (b: Uint8Array) => {
        if (first < 0) first = Math.round(performance.now() - ts);
        parts++;
        c.enqueue(b);
      };
      produce(emit).then(
        (bytes) => {
          if (parts === 0) emit(bytes);
          done(first, Math.round(performance.now() - ts), parts);
          c.close();
        },
        (e) => c.error(e),
      );
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'video/mp4' } });
}
