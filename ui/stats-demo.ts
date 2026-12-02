// Demo of the loading ring and the stats panel, without the Service Worker: a canvas loops as the "video",
// and the five jumps of the bad-link fixture (synthetic timings over the default test file's real layout) are
// replayed in real time into both.
//   ?stats=1           panel open
//   ?freeze=waiting    stop the clock before the first byte of the first jump (also ?freeze=30, ?freeze=80: percent)

import { badLinkJumps } from './fixtures/bad-link-jumps.ts';
import { replayMessages } from './fixtures/replay.ts';
import { LoadProgress, SAFARI_HLS } from './load-progress.ts';
import { mountLoadRing } from './load-ring.ts';
import { mountStatsOverlay } from './stats-overlay.ts';
import { parseSwStat, SW_STATS_CHANNEL, type SwStat } from './sw-stats-protocol.ts';

const q = new URLSearchParams(location.search);
const freeze = q.get('freeze');
const v = document.querySelector('video') as HTMLVideoElement;
const host = v.parentElement as HTMLElement;

// The looping picture: a slow gradient sweep with a clock, drawn on a canvas and streamed into the <video>.
const canvas = document.createElement('canvas');
canvas.width = 640;
canvas.height = 360;
const g = canvas.getContext('2d') as CanvasRenderingContext2D;
const draw = (t: number) => {
  const x = (t / 20) % 640;
  const grad = g.createLinearGradient(x - 640, 0, x + 640, 360);
  grad.addColorStop(0, '#1b2735');
  grad.addColorStop(0.5, '#3a6073');
  grad.addColorStop(1, '#1b2735');
  g.fillStyle = grad;
  g.fillRect(0, 0, 640, 360);
  g.fillStyle = 'rgb(255 255 255 / 0.85)';
  g.font = '600 28px -apple-system, system-ui, sans-serif';
  g.fillText(`Demo picture · ${(t / 1000).toFixed(1)} s`, 32, 320);
  requestAnimationFrame(draw);
};
requestAnimationFrame(draw);
v.srcObject = canvas.captureStream(30);
v.play().catch(() => {});

// The replay: SW-clock times shifted onto this page's clock.
const msgs = replayMessages(badLinkJumps);
const model = new LoadProgress(SAFARI_HLS);
let frozenAt: number | null = null;
const clock = () => frozenAt ?? performance.timeOrigin + performance.now();
const ring = mountLoadRing(host, model, clock);
const stats = mountStatsOverlay(v, host, q.get('stats') === '1');
// Through a BroadcastChannel and the protocol's parser, as the Service Worker's messages will come.
const tx = new BroadcastChannel(SW_STATS_CHANNEL);
const rx = new BroadcastChannel(SW_STATS_CHANNEL);
rx.addEventListener('message', (e) => {
  const m = parseSwStat(e.data);
  if (!m) return;
  model.feed(m);
  stats.feed(m);
});
const send = (m: SwStat) => tx.postMessage(m);
send({ type: 'media-info', videoCodec: 'avc1.64001f', audioCodec: 'ec-3', width: 1280, height: 720, at: 0 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const reached = (at: number) => {
  const view = freeze && freeze !== 'waiting' ? model.view(at) : null;
  return view ? view.fraction >= Number(freeze) / 100 : false;
};
const now = () => performance.timeOrigin + performance.now();

type Jump = (typeof badLinkJumps.jumps)[number];
// Messages in [from, to) on the SW clock.
const between = (from: number, to: number) => msgs.filter((m) => m.at >= from && m.at < to);

// One jump in real time; true when the clock froze in it (screenshots).
async function playJump(j: Jump, since: number): Promise<boolean> {
  const pic = j.at + (j.ms ?? 0);
  const shift = now() - j.at;
  for (const m of between(since, j.at)) send({ ...m, at: m.at + shift }); // what came before, at once
  model.start(j.to, j.at + shift);
  ring.begin();
  if (freeze === 'waiting') {
    await sleep(400); // the ring shows after 300 ms; the first byte comes after ~450
    frozenAt = now();
    return true;
  }
  for (const m of between(j.at, pic)) {
    await sleep(m.at + shift - now());
    send({ ...m, at: m.at + shift });
    if (reached(m.at + shift)) {
      frozenAt = m.at + shift;
      return true;
    }
  }
  await sleep(pic + shift - now());
  stats.noteJump(j.ms ?? 0);
  model.end();
  ring.end();
  return false;
}

async function play(): Promise<void> {
  for (;;) {
    let since = -Infinity;
    for (const j of badLinkJumps.jumps) {
      if (j.ms === null) continue;
      if (await playJump(j, since)) return;
      since = j.at + j.ms;
      await sleep(1500);
    }
  }
}
play();
