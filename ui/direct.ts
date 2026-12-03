// direct/index.html: the file as it is, `<video src>`, no Service Worker and no repackaging (#15). The comparison for
// what sws/index.html does to a Matroska file: if an MP4 of the same codecs plays here but not there (or the
// other way round), the worker is what changed it. Timed with the same measure() as every other page.
//   ?src=media/FILE  the file (default: the default test file)   ?seeks=a,b  where to jump   ?muted=0  sound on
import { directArm } from './arms.ts';
import { $ } from './dom.ts';
import { startChain } from './frame-chain.ts';
import { measure } from './measure.ts';
import { traceMedia } from './media-trace.ts';
import { releaseVideo } from './release-video.ts';
import { createReport } from './report.ts';
import { askedJumps, DEFAULT_SRC } from './test-media.ts';

const q = new URLSearchParams(location.search);
const test = q.get('r');
const v = document.createElement('video');
for (const [k, value] of Object.entries({ 'aria-label': 'Test video', muted: '', playsinline: '', controls: '' }))
  v.setAttribute(k, value);
v.muted = q.get('muted') !== '0';
const player = document.createElement('div');
player.className = 'player';
player.append(v);
$('main').append(player);

const report = createReport(test ?? '');
traceMedia(v, report.log);
const chain = startChain(v);
v.addEventListener('error', () => report.fail(`video ${v.error?.code} ${v.error?.message}`));
addEventListener(
  'pagehide',
  () => {
    chain.stop();
    report.close();
    releaseVideo(v);
  },
  { once: true },
);

// ?r (the test id) rides on the media URL, for the Mac's request log, as on the other pages.
const media = new URL(`/${q.get('src') || DEFAULT_SRC}`, location.href);
if (test) media.searchParams.set('r', test);
const t0 = performance.now();
v.src = media.href;
v.play().catch((e: Error) => report.log(`play() ${e.name}`));
measure(v, {
  arm: directArm(q),
  startT0: t0,
  seeks: askedJumps(q),
  log: report.log,
  report,
  chain,
}).then(
  () => report.done(),
  (e) => report.fail(String(e)),
);
