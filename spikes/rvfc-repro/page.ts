// A minimal reproduction for a WebKit bug (#29): after some seeks in a native-HLS <video>, requestVideoFrameCallback
// stops firing while the picture keeps playing. No Service Worker, no framework: a plain <video src>, a list of
// seeks, and for each one a 3 s window counting frame callbacks and changes in a small canvas the video is drawn
// into on every animation frame. Each window starts at the `seeked` event. Built unminified (rolldown.config.ts) so the bundle can be attached to the report.
//   ?src=URL          what to play (an HLS playlist or an MP4)
//   ?seeks=777,1553   targets in seconds; default 35, 70, 20, 90 and 55% of the duration, 10 s before the end
//   ?window=3000      how long each window counts, from the end of the seek (ms)
//   ?draw=0           don't draw the video onto a canvas (drawing it every frame kept callbacks firing on the
//                     iPhone in the lab's rounds diag17 and diag18); a window then judges the picture by the clock
//   ?chain=0          request callbacks the way the lab's player does instead: no chain between seeks; before
//                     each seek, one request that asks again until a frame within 2 s of the target arrives,
//                     then stops (ui/measure.ts jump()). A window then reports whether that frame came.
//   ?report=1         also send each line of the result to the page's server (the lab's /events), for a phone

interface Row {
  // 0 is startup (the first 3 s of playback), then one row per seek.
  seek: number;
  target: number;
  // seek call to the `seeked` event; null at startup or if `seeked` never came
  seekedMs: number | null;
  // callbacks of the running chain in the window
  rvfc: number;
  // whether the request made just before the seek fired
  oneShot: boolean;
  canvasChanges: number;
  // currentTime at the end of the window minus at its start
  played: number;
  decodedFrames: number;
}

const q = new URLSearchParams(location.search);
const src = q.get('src') ?? '/m/hls/index.m3u8';
const windowMs = Number(q.get('window') ?? 3000);
const shares = [0.35, 0.7, 0.2, 0.9, 0.55];
const drawing = q.get('draw') !== '0';
const chain = q.get('chain') !== '0';
// With ?report=1, one line to the lab's event log (as a 'debug' event; ui/events.ts).
const report = (line: string) => {
  if (q.get('report') === '1')
    navigator.sendBeacon('/events', JSON.stringify({ type: 'debug', src: 'rvfc-repro', line: line.slice(0, 900) }));
};

const video = document.createElement('video');
video.muted = true;
video.playsInline = true;
video.controls = true;
video.width = 640;
const canvas = Object.assign(document.createElement('canvas'), { width: 32, height: 18 });
const out = document.createElement('pre');
document.body.append(video, canvas, out);
const g = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const once = (type: string, ms: number) =>
  new Promise<boolean>((r) => {
    const t = setTimeout(() => r(false), ms);
    video.addEventListener(
      type,
      () => {
        clearTimeout(t);
        r(true);
      },
      { once: true },
    );
  });
const decoded = () => video.getVideoPlaybackQuality().totalVideoFrames;

// The canvas: the video drawn on every animation frame; a draw whose pixels differ from the last one is a change.
let canvasChanges = 0;
let last = '';
function draw(): void {
  g.drawImage(video, 0, 0, canvas.width, canvas.height);
  const pixels = g.getImageData(0, 0, canvas.width, canvas.height).data.join();
  if (pixels !== last) canvasChanges++;
  last = pixels;
  if (drawing) requestAnimationFrame(draw);
}

// The frame callbacks, as the lab makes them: one chain, each callback asking for the next, running across every
// seek; and before each seek a single request of its own, which counts if it fires before its window ends.
let rvfc = 0;
function count(): void {
  rvfc++;
  video.requestVideoFrameCallback(count);
}
function oneShot(target?: number): () => boolean {
  let fired = false;
  if (chain || target === undefined) {
    video.requestVideoFrameCallback(() => {
      fired = true;
    });
  } else {
    // As the lab: ask again until a frame near the target, then stop asking.
    const cb: VideoFrameRequestCallback = (_now, md) => {
      rvfc++;
      if (Math.abs(md.mediaTime - target) < 2) fired = true;
      else video.requestVideoFrameCallback(cb);
    };
    video.requestVideoFrameCallback(cb);
  }
  return () => fired;
}

async function measure(seek: number, target: number, seekedMs: number | null, shot: () => boolean): Promise<Row> {
  rvfc = 0;
  canvasChanges = 0;
  const [t0, d0] = [video.currentTime, decoded()];
  await sleep(windowMs);
  const played = video.currentTime - t0;
  return { seek, target, seekedMs, rvfc, oneShot: shot(), canvasChanges, played, decodedFrames: decoded() - d0 };
}

// A seek's window "lost" callbacks when the picture moved (the clock advanced over half a second and the canvas
// changed several times) but rVFC fired for under half of those changes. The startup row (seek 0) is not a seek.
// Without drawing (?draw=0) the picture is judged by the clock alone: about 24 frames a second of playing time.
function lost(r: Row): boolean {
  if (!chain) return r.seek > 0 && r.played > 0.5 && !r.oneShot;
  const frames = drawing ? r.canvasChanges : Math.round(r.played * 24);
  return r.seek > 0 && r.played > 0.5 && frames >= 5 && r.rvfc < frames / 2;
}

function verdict(rows: Row[]): string {
  const stopped = rows.find(lost);
  if (stopped) {
    const later = rows.filter((r) => r.seek > stopped.seek);
    const after =
      later.length === 0
        ? ' (the last seek: no later window to check)'
        : later.every(lost)
          ? ', and in every later window'
          : ', then came back';
    if (!chain)
      return `no frame callback near the target after seek ${stopped.seek} (to ${stopped.target} s) while the clock played ${stopped.played.toFixed(2)} s${after}`;
    return `rVFC fired for ${stopped.rvfc} of ${drawing ? `${stopped.canvasChanges} canvas changes` : `about ${Math.round(stopped.played * 24)} frames played`} after seek ${stopped.seek} (to ${stopped.target} s)${after}`;
  }
  if (rows.some((r) => r.seek > 0 && r.rvfc === 0)) return 'rVFC stopped, but so did the picture: no new frames either';
  return 'rVFC kept pace with the picture after every seek';
}

function table(rows: Row[]): string {
  const head = 'seek  target  seeked(ms)  rVFC  one-shot  canvas  played(s)  decoded';
  const lines = rows.map((r) =>
    [
      String(r.seek).padStart(4),
      String(r.target).padStart(7),
      String(r.seekedMs ?? '-').padStart(11),
      String(r.rvfc).padStart(5),
      (r.oneShot ? 'yes' : 'no').padStart(9),
      String(r.canvasChanges).padStart(7),
      r.played.toFixed(2).padStart(10),
      String(r.decodedFrames).padStart(8),
    ].join(' '),
  );
  return [head, ...lines].join('\n');
}

async function main(): Promise<void> {
  video.src = src;
  const playing = once('playing', 20000);
  await video.play();
  if (!(await playing)) throw new Error('never started playing');
  if (drawing) requestAnimationFrame(draw);
  if (chain) video.requestVideoFrameCallback(count);
  const end = video.duration - 10;
  const targets =
    q
      .get('seeks')
      ?.split(',')
      .map(Number)
      .filter((t) => t < video.duration) ??
    shares.map((s) => Math.min(Math.round(s * video.duration), Math.floor(end)));
  const rows = [await measure(0, 0, null, oneShot())];
  for (const [i, target] of targets.entries()) {
    const t = performance.now();
    const seeked = once('seeked', 15000);
    const shot = oneShot(target);
    video.currentTime = target;
    const ok = await seeked;
    rows.push(await measure(i + 1, target, ok ? Math.round(performance.now() - t) : null, shot));
    out.textContent = table(rows);
  }
  const result = { userAgent: navigator.userAgent, src, windowMs, rows, verdict: verdict(rows) };
  out.textContent = `${table(rows)}\n\n${result.verdict}`;
  Object.assign(window, { rvfcResult: result });
  report(`ua ${navigator.userAgent}`);
  for (const r of rows) report(`row ${JSON.stringify(r)}`);
  report(`verdict ${result.verdict}`);
}

main().catch((e: Error) => {
  out.textContent = `error: ${e.message}`;
  report(`error ${e.message}`);
  Object.assign(window, { rvfcResult: { userAgent: navigator.userAgent, src, error: e.message } });
});
