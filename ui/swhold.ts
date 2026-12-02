// Slow-response check: plays the 40 s fixture while the Service Worker holds segment 3 for ?hold
// seconds, to learn how long Safari lets a Service Worker response wait before giving up.
import { $ } from './dom.ts';
import { attachPlayerStatus } from './player-status.ts';
import { debug } from './send.ts';

const hold = Number(new URLSearchParams(location.search).get('hold') ?? 80);
const v = $<HTMLVideoElement>('#v');
const list = $<HTMLOListElement>('#o');
attachPlayerStatus(v);
const log = (m: string) => {
  list.append(Object.assign(document.createElement('li'), { textContent: m }));
  debug('swhold', m);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

try {
  await navigator.serviceWorker.register('/swhold/sw.js', { scope: '/swhold/' });
  if (!navigator.serviceWorker.controller) {
    await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  }
  let stallAt: number | null = null;
  const t0 = performance.now();
  v.addEventListener('waiting', () => {
    stallAt = performance.now();
    log(`waiting at t=${v.currentTime.toFixed(1)}`);
  });
  v.addEventListener('playing', () => {
    if (stallAt !== null)
      log(`resumed after ${((performance.now() - stallAt) / 1000).toFixed(1)}s stall at t=${v.currentTime.toFixed(1)}`);
    stallAt = null;
  });
  v.addEventListener('error', () => log(`ERROR ${v.error?.code} ${v.error?.message}`));
  v.src = `/swhold/v/index.m3u8?hold=${hold}`;
  v.play().catch((e: Error) => log(`play ${e.name}`));
  while ((performance.now() - t0) / 1000 < hold + 40 && !v.ended && !v.error) await sleep(1000);
  // Is the Service Worker still alive and intercepting?
  const probe = await fetch('/swhold/v/index.m3u8?hold=0').then(
    (r) => String(r.status),
    (e: Error) => `fetch failed ${e.name}`,
  );
  log(
    `RESULT hold=${hold}s reached t=${v.currentTime.toFixed(1)} ended=${v.ended} error=${v.error?.code ?? '-'} stalledNow=${stallAt !== null} swProbe=${probe} wall=${((performance.now() - t0) / 1000).toFixed(0)}s`,
  );
  log('DONE');
} catch (e) {
  log(`EXC ${e}`);
}
