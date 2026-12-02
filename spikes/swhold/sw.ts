// Holds one HLS segment's response for ?hold=N seconds, to test how long Safari lets respondWith wait.
// A module, so this `self` shadows the global one instead of colliding with it.
export {};

declare const self: ServiceWorkerGlobalScope;

const log = (m: string) => {
  const event = { type: 'debug', src: 'swhold-sw', line: m };
  fetch('/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  }).catch(() => {});
};
let holdSec = 0;

self.addEventListener('install', () => {
  void self.skipWaiting();
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (!u.pathname.startsWith('/swhold/v/')) return;
  const file = u.pathname.slice('/swhold/v/'.length);
  if (file === 'index.m3u8') holdSec = Number(u.searchParams.get('hold') ?? 0);
  e.respondWith(
    (async () => {
      const t0 = Date.now();
      if (file === 'index3.m4s' && holdSec > 0) {
        log(`holding ${file} for ${holdSec}s`);
        await new Promise((r) => setTimeout(r, holdSec * 1000));
        log(`releasing ${file} after ${(Date.now() - t0) / 1000}s aborted=${e.request.signal.aborted}`);
      } else log(`serving ${file}`);
      const r = await fetch(`/swt-src/${file}`);
      const type = file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4';
      return new Response(await r.arrayBuffer(), { status: r.status, headers: { 'Content-Type': type } });
    })(),
  );
});
