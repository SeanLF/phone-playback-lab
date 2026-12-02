// Service Worker + Safari's native HLS player, timed with the same measure() as the current player.
//   ?seg=N  target segment length (s)   ?ahead=N  build N segments ahead   ?bw=F  declare F × average bitrate
//   ?exact=1  fetch only the clusters a segment lives in   ?stream=1  stream segment bodies, a fragment per keyframe
//   ?tail=exact  read the file's index from where it starts, not the last 4 MiB
import { armLabel } from './arms.ts';
import { $ } from './dom.ts';
import { measure } from './measure.ts';
import { traceMedia } from './media-trace.ts';
import { attachPlayerStatus } from './player-status.ts';
import { releaseOnExit } from './release-video.ts';
import { createReport } from './report.ts';
import { askedJumps, DEFAULT_JUMPS, DEFAULT_SRC } from './test-media.ts';

const q = new URLSearchParams(location.search);
const v = $<HTMLVideoElement>('#v');
const seeks = askedJumps(q);
const report = createReport(seeks ?? DEFAULT_JUMPS);
const { log } = report;
const status = attachPlayerStatus(v);
traceMedia(v, log);
// ?keep=1 leaves the player alive after the test, as before #29's fix, to compare.
const release = q.get('keep') === '1' ? () => {} : releaseOnExit(v);
const seg = Number(q.get('seg') ?? 2),
  ahead = Number(q.get('ahead') ?? 0),
  bw = q.get('bw'),
  exact = q.get('exact') === '1',
  stream = q.get('stream') === '1',
  tail = q.get('tail') === 'exact';
const variant = `sws${seg}${exact ? 'x' : ''}${tail ? 't' : ''}${stream ? 's' : ''}${ahead > 0 ? `a${ahead}` : ''}${bw ? `bw${bw}` : ''}`;
document.title = `Prototype: ${armLabel(variant)}`;
const arm = q.get('arm') ?? variant;

try {
  const reg = await navigator.serviceWorker.register('/sws/sw.js', { scope: '/sws/' });
  await reg.update(); // pick up a rebuilt sw.js before measuring
  if (!navigator.serviceWorker.controller) {
    await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  }
  v.addEventListener('error', () => report.fail(`video ${v.error?.code} ${v.error?.message}`));
  const t0 = performance.now();
  // ?fresh drops the Service Worker's cached session, so every run starts cold.
  const base = `/sws/v/${seg}/${encodeURIComponent(q.get('src') ?? DEFAULT_SRC)}/`;
  // ?r (the test id) rides on the Service Worker's byte-range requests, for the Mac's request log.
  const r = q.get('r');
  const query = `ahead=${ahead}${exact ? '&exact=1' : ''}${tail ? '&tail=exact' : ''}${stream ? '&stream=1' : ''}${r ? `&r=${encodeURIComponent(r)}` : ''}&fresh=${Date.now()}`;
  v.src = bw ? `${base}master.m3u8?bw=${bw}&${query}` : `${base}index.m3u8?${query}`;
  v.play().catch((e: Error) => log(`play() ${e.name}`));
  await measure(v, { arm, startT0: t0, seeks, log, report, nudge: q.has('nudge') });
  report.done();
} catch (e) {
  status.fail(String(e));
  report.fail(String(e));
} finally {
  release();
}
