// Service Worker + Safari's native HLS player, timed with the same measure() as the current player.
//   ?seg=N  target segment length (s)   ?ahead=N  build N segments ahead   ?bw=F  declare F × average bitrate
//   ?exact=1  fetch only the clusters a segment lives in   ?stream=1  stream segment bodies, a fragment per keyframe
//   ?tail=exact  read the file's index from where it starts, not the last 4 MiB
//   ?chain=0  time jumps from a request per jump instead of one frame-callback chain kept running all test (#29);
//   the chain is on by default
//   ?muted=0  play with sound on (muted by default)   ?off=a,b  switch parts of this page off to bisect #29 (names at offParts, ui/test-media.ts); none by default
//   ?index=early  fetch the file's end (its index) alongside the header   ?pre0=1  prefetch after the header as soon
//   as it is in, while the index loads
// run() puts the test into a container and runs it: sws/index.html calls it for its own <main>
// (ui/sws-page.ts), and the phone's remote calls it for a test asked for with frame=0, in its own document
// instead of an iframe (#34), from this module built alone as sws/test.js.
import { armLabel, swsArm } from './arms.ts';
import { type Chain, startChain } from './frame-chain.ts';
import { measure } from './measure.ts';
import { traceMedia } from './media-trace.ts';
import { releaseVideo } from './release-video.ts';
import { createReport } from './report.ts';
import { askedJumps, DEFAULT_SRC, offParts } from './test-media.ts';

export interface TestRun {
  // The page's title, naming its variant.
  title: string;
  // Settles when the test has reported its end and freed its video.
  ended: Promise<void>;
  // Takes the test off the screen: it reports nothing more and its video's player is freed.
  stop(): void;
}

// The video's address: the Service Worker's playlist for the file and the variant the query asks for. ?r (the
// test id) rides on the worker's byte-range requests, for the Mac's request log; ?fresh drops the worker's
// cached session, so every run starts cold.
export function playlist(q: URLSearchParams): string {
  const seg = Number(q.get('seg') ?? 2),
    ahead = Number(q.get('ahead') ?? 0),
    bw = q.get('bw'),
    r = q.get('r');
  const base = `/sws/v/${seg}/${encodeURIComponent(q.get('src') ?? DEFAULT_SRC)}/`;
  const query = new URLSearchParams({ ahead: String(ahead) });
  if (q.get('exact') === '1') query.set('exact', '1');
  if (q.get('tail') === 'exact') query.set('tail', 'exact');
  if (q.get('stream') === '1') query.set('stream', '1');
  if (q.get('index') === 'early') query.set('index', 'early');
  if (q.get('pre0') === '1') query.set('pre0', '1');
  if (r) query.set('r', r);
  query.set('fresh', String(Date.now()));
  return bw ? `${base}master.m3u8?bw=${bw}&${query}` : `${base}index.m3u8?${query}`;
}

// Registers the Service Worker and waits until it controls the page; false if the test was stopped meanwhile.
export async function workerControls(stopped: () => boolean): Promise<boolean> {
  const reg = await navigator.serviceWorker.register('/sws/sw.js', { scope: '/sws/' });
  await reg.update(); // pick up a rebuilt sw.js before measuring
  if (stopped()) return false;
  if (!navigator.serviceWorker.controller) {
    await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    if (stopped()) return false;
  }
  return true;
}

// q: the test page's query. frameless: whether it runs in the remote's own document; its arm says so, so a
// round keeps the two apart.
export function run(main: HTMLElement, q: URLSearchParams, frameless = false): TestRun {
  const variant = swsArm(q, frameless);
  const title = `Prototype: ${armLabel(variant)}`;
  const arm = variant;

  const player = document.createElement('div');
  player.className = 'player';
  const v = document.createElement('video');
  const attributes = { 'aria-label': 'Test video', muted: '', playsinline: '', controls: '' };
  for (const [k, value] of Object.entries(attributes)) v.setAttribute(k, value);
  v.muted = q.get('muted') !== '0'; // ?muted=0: sound on, to see whether muting hides the audio decoder (#15)
  const off = offParts(q);
  if (off.has('controls')) v.removeAttribute('controls');
  player.append(v);
  main.append(player);

  const seeks = askedJumps(q);
  const report = createReport(q.get('r') ?? '', off);
  const { log } = report;
  if (!off.has('trace')) traceMedia(v, log);
  // ?keep=1 leaves the player alive after the test, as before #29's fix, to compare. Otherwise its box is
  // blanked first (same size), so the emptied player's 00:00 never shows; this runs
  // after the test's last report, so it can't change what was measured.
  const release =
    q.get('keep') === '1'
      ? () => {}
      : () => {
          player.classList.add('released');
          releaseVideo(v);
        };
  // measure() can't be cancelled, and a stopped test's would go on marking jumps in the remote's document
  // beside the next test's. Stopped, its video is paused, so before its next jump it logs that it restarts
  // the player: that log throws, and so do the report's results (ui/report.ts close), ending it there.
  let stopped = false;
  // The test's frame-callback chain (?chain=0: none). Its own stop ends the callbacks, so stopping the test does too.
  let chain: Chain | null = null;
  const measured = (line: string) => {
    if (stopped) throw new Error('The test was stopped.');
    log(line);
  };

  async function test(): Promise<void> {
    try {
      // Unmounted while waiting: touch neither the video nor the clock, or the next test inherits a mark.
      if (!off.has('sw') && !(await workerControls(() => stopped))) return;
      v.addEventListener('error', () => report.fail(`video ${v.error?.code} ${v.error?.message}`));
      const t0 = performance.now();
      v.src = off.has('sw') ? (q.get('hls') ?? '') : playlist(q); // ?off=sw&hls=URL: a static HLS, no worker
      v.play().catch((e: Error) => log(`play() ${e.name}`));
      chain = q.get('chain') !== '0' ? startChain(v) : null;
      await measure(v, {
        arm,
        startT0: t0,
        seeks,
        log: measured,
        report,
        nudge: q.has('nudge'),
        canvas: q.has('canvas'),
        chain,
        off,
      });
      report.done();
    } catch (e) {
      report.fail(String(e));
    } finally {
      chain?.stop();
      release();
    }
  }

  return {
    title,
    ended: test(),
    stop() {
      stopped = true;
      chain?.stop();
      report.close();
      v.pause();
      release();
    },
  };
}
