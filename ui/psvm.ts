// The current player (playsvideo engine: hls.js over ManagedMediaSource), timed with measure().
import { PlaysVideoEngine } from 'playsvideo';
import { measure } from './measure.ts';
import { attachPlayerStatus } from './player-status.ts';
import { createReport } from './report.ts';
import { askedJumps, DEFAULT_JUMPS, DEFAULT_SRC } from './test-media.ts';

const q = new URLSearchParams(location.search);
const seeks = askedJumps(q);
const report = createReport(seeks ?? DEFAULT_JUMPS, q.get('r') ?? '');
const log = report.log;
const v = document.getElementById('v') as HTMLVideoElement;
const status = attachPlayerStatus(v);
const engine = new PlaysVideoEngine(v);
let finished = false;
engine.addEventListener('error', (e: Event) => {
  const d = (e as CustomEvent).detail;
  if (finished) return;
  status.fail(String(d?.message ?? d));
  report.fail(`engine ${d?.message ?? d}`);
});
const t0 = performance.now();
// ?r (the test id) rides on the media URL, so the Mac's request log can attribute the worker's byte-range requests
// (their Referer is the worker script, not this page); the server ignores the query when serving.
const media = new URL(`/${q.get('src') || DEFAULT_SRC}`, location.href);
const test = q.get('r');
if (test) media.searchParams.set('r', test);
engine.loadUrl(media.href);
v.play().catch(() => {});
engine.addEventListener('ready', () => v.play().catch((e) => log(`play() ${e.name}`)), { once: true });
measure(v, {
  arm: q.get('arm') || 'psv',
  startT0: t0,
  seeks,
  log,
  report,
}).then(
  () => {
    finished = true;
    report.done();
  },
  (e) => report.fail(String(e)),
);
