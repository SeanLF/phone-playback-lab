// Shared startup + seek timing for any player on a <video>. Same metric for every arm.
// Startup: load call -> first presented frame (requestVideoFrameCallback).
// Seek: currentTime set -> first presented frame within 2 s of the target (ms), and -> clock past
// target+0.1 with no seek pending (advanceMs). Both reported; ms is primary. Each is also a User
// Timing measure ("startup", "jump N"), so Web Inspector's timeline shows them.

import { changed, compare, describe, snapshot } from './canvas-detector.ts';
import { decodeOnce } from './decode-sample.ts';
import type { DecodeEvent, JumpEvent, StartupEvent } from './events.ts';
import type { Chain } from './frame-chain.ts';
import { noTiming, type Stamps, userTiming } from './stamps.ts';
import { jumpTargets } from './test-media.ts';

export interface Reporter {
  start(e: Omit<StartupEvent, 'test'>): void;
  seek(e: Omit<JumpEvent, 'test'>): void;
  decode(e: Omit<DecodeEvent, 'test'>): void;
}
export interface MeasureOptions {
  arm: string;
  startT0: number;
  /** The jumps the URL asked for (?seeks=); null: the default plan, fitted to the file's duration. */
  seeks: number[] | null;
  report: Reporter;
  log?: (line: string) => void;
  /**
   * Diagnosis (#29), off by default: also time each jump by drawing the video onto a canvas every frame. Drawing
   * changes how Safari renders the video (rounds diag17, diag18: no lost frame callbacks while it ran, against
   * about half of tests before), so it is not a neutral second detector.
   */
  canvas?: boolean;
  /** Diagnosis (#29): after a jump with no picture, try to bring the picture back and log what worked. */
  nudge?: boolean;
  /** Diagnosis (#29): parts of the page switched off (offParts, ui/test-media.ts); none by default. */
  off?: ReadonlySet<string>;
  /**
   * Diagnosis (#29), on by default (?chain=0 turns it off): one frame-callback chain runs from the start of the test
   * to its end (the caller starts and stops it), and a jump's picture is the first callback after the seek call near the target, instead of one callback
   * requested before each seek. In desktop WebKit no per-seek request fired after a seek unless another chain was
   * running (www/rvfc-repro, chain=0&draw=0 against draw=0).
   */
  chain?: Chain | null;
}

// When a frame reached the screen. presentationTime comes from the compositor, so main-thread work
// can't delay it, but Safari puts it on another clock for MediaSource video (days off); then fall
// back to the callback's own timestamp, the start of that frame's rendering step.
type Clock = 'presented' | 'callback';
const frameTime = (now: number, md: VideoFrameCallbackMetadata): [number, Clock] =>
  Math.abs(md.presentationTime - now) < 1000 ? [md.presentationTime, 'presented'] : [now, 'callback'];
let clock: Clock = 'presented';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Records a User Timing measure from start to end and returns its length, rounded; null if no end.
const timing = (name: string, start: number, end: number | null, t: Stamps): number | null =>
  end === null ? null : Math.round(t.length(name, start, end));

const firstFrame = (v: HTMLVideoElement): Promise<number | null> =>
  new Promise((res) => {
    const t = setTimeout(() => res(null), 45000);
    v.requestVideoFrameCallback((now, md) => {
      clearTimeout(t);
      const [at, c] = frameTime(now, md);
      clock = c;
      res(at);
    });
  });

// One jump: returns when the picture at the target showed (pictureAt) and the clock moved past it
// (movedAt), as performance.now() times; null for what never happened within 30 s.
async function jump(
  v: HTMLVideoElement,
  target: number,
  ts: number,
  before: Uint8ClampedArray | string | null,
  log?: (line: string) => void,
  nextFrame: (f: () => void) => void = requestAnimationFrame, // ?off=raf: a 16 ms timer instead
  chain: Chain | null = null, // the default chain: the picture comes from the running chain, not a request of its own
) {
  let pictureAt: number | null = null,
    movedAt: number | null = null,
    canvasAt: number | null = null,
    draws = 0,
    seen = 'none',
    missed = 0;
  // The second detector (#29: after some seeks Safari stops calling requestVideoFrameCallback while the
  // picture plays): the first animation frame whose drawn video differs from `before`, the frame drawn
  // before the jump's clock started (so drawing it isn't timed).
  const cb: VideoFrameRequestCallback = (now, md) => {
    // Frames whose own time is far from the target: log the first few, so a timeline shift shows its size.
    if (Math.abs(md.mediaTime - target) >= 2 && missed++ < 3)
      log?.(`frame mediaTime=${md.mediaTime.toFixed(3)} currentTime=${v.currentTime.toFixed(3)} target=${target}`);
    if (Math.abs(md.mediaTime - target) < 2) {
      const [at, c] = frameTime(now, md);
      clock = c;
      pictureAt = at;
    } else v.requestVideoFrameCallback(cb);
  };
  if (chain)
    chain.waitFor(performance.now(), target, (now, md) => {
      const [at, c] = frameTime(now, md);
      clock = c;
      pictureAt = at;
    });
  else v.requestVideoFrameCallback(cb);
  v.currentTime = target;
  await new Promise<void>((res) => {
    // Whether the clock is past `from` seconds after the target and still near it.
    const near = (from: number) => !v.seeking && v.currentTime >= target + from && v.currentTime < target + 5;
    // One draw for the canvas detector.
    const look = (t: number) => {
      if (before === null) return;
      const now = snapshot(v);
      draws++;
      seen = typeof now === 'string' ? now : describe(before, now);
      if (changed(before, now)) canvasAt = t;
    };
    const tick = () => {
      const t = performance.now();
      if (movedAt === null && near(0.1)) movedAt = t;
      if (before !== null && canvasAt === null && near(-0.5)) look(t);
      if ((movedAt !== null && (pictureAt !== null || t > movedAt + 1000)) || t - ts > 30000) return res();
      nextFrame(tick);
    };
    tick();
  });
  if (before !== null && canvasAt === null)
    log?.(
      `canvas jump to ${target}: no change in ${draws} draws; last ${seen}; before ${typeof before === 'string' ? before : 'ok'}`,
    );
  return { pictureAt, movedAt, canvasAt };
}

// Whether a frame is presented within ms.
const frameWithin = (v: HTMLVideoElement, ms: number) =>
  new Promise<boolean>((res) => {
    const t = setTimeout(() => res(false), ms);
    v.requestVideoFrameCallback(() => {
      clearTimeout(t);
      res(true);
    });
  });

// After a jump with no picture, try in turn to bring the picture back, logging which step did (#29). The phone's
// log (diag11) shows Safari's media process still decoding and displaying frames into its queue, so the break is
// after it, where WebKit hosts the video's layer in the page: the first steps make WebKit host it again.
const NUDGES: [string, (v: HTMLVideoElement) => void | Promise<void>][] = [
  [
    'hiding and showing the video',
    (v) => {
      v.style.display = 'none';
      void v.offsetWidth; // force layout with the video gone
      v.style.display = '';
    },
  ],
  [
    'taking the video out of the page and back',
    async (v) => {
      const at = v.nextSibling;
      const parent = v.parentNode;
      v.remove();
      parent?.insertBefore(v, at);
      await v.play().catch(() => {});
    },
  ],
  [
    'pause and play',
    async (v) => {
      v.pause();
      await v.play().catch(() => {});
    },
  ],
  [
    'a 50 ms seek',
    (v) => {
      v.currentTime += 0.05;
    },
  ],
];

async function nudge(v: HTMLVideoElement, i: number, log?: (line: string) => void) {
  for (const [name, step] of NUDGES) {
    await step(v);
    if (await frameWithin(v, 2000)) return log?.(`nudge jump ${i + 1}: picture back after ${name}`);
  }
  log?.(`nudge jump ${i + 1}: no picture after any nudge`);
}

// After each jump: log the decoder's state, and after a jump with no frame callback (#29), whether the clock
// moves (and, with ?canvas=1, whether drawn frames change). Returns where the jump landed and the dropped
// frames, read before that 1 s probe lets the player run on.
async function afterJump(
  v: HTMLVideoElement,
  i: number,
  pictureAt: number | null,
  canvas: boolean,
  log?: (line: string) => void,
  off = false,
) {
  if (off) return { landed: v.currentTime, dropped: 0 }; // ?off=after
  const q = v.getVideoPlaybackQuality();
  const decoded = (v as HTMLVideoElement & { webkitDecodedFrameCount?: number }).webkitDecodedFrameCount;
  const ranges = Array.from(
    { length: v.buffered.length },
    (_, k) => `${v.buffered.start(k).toFixed(1)}-${v.buffered.end(k).toFixed(1)}`,
  );
  const landed = v.currentTime;
  const dropped = q.droppedVideoFrames;
  let still = '';
  if (pictureAt === null) {
    const ct0 = v.currentTime;
    const first = canvas ? snapshot(v) : null;
    await sleep(1000);
    const drawn = first === null ? '' : ` canvas=${compare(first, snapshot(v))}`;
    still = ` paused=${v.paused} seeking=${v.seeking} ended=${v.ended} time=${v.currentTime.toFixed(2)} moved1s=${(v.currentTime - ct0).toFixed(2)} rate=${v.playbackRate}${drawn}`;
  }
  log?.(
    `after jump ${i + 1}: total=${q.totalVideoFrames} dropped=${q.droppedVideoFrames} corrupted=${q.corruptedVideoFrames} decoded=${decoded ?? '?'} ready=${v.readyState} net=${v.networkState} buffered=${ranges.join(',')}${still}`,
  );
  return { landed, dropped };
}

async function runTest(
  v: HTMLVideoElement,
  { arm, startT0, seeks, report, log, nudge: tryNudge, canvas = false, off = new Set() }: MeasureOptions,
  chain: Chain | null,
) {
  const stamps = off.has('marks') ? noTiming : userTiming;
  const poll = off.has('raf') ? (f: () => void) => void setTimeout(f, 16) : undefined;
  stamps.mark('load', startT0);
  const firstFrameMs = timing('startup', startT0, await firstFrame(v), stamps);
  const jumps = jumpTargets(v.duration, seeks);
  report.start({ type: 'startup', arm, firstFrameMs, clock, duration: v.duration || 0, jumps });
  // Once, after the first 2.5 s of play (the pause before the first jump): did the sound decode? (#15)
  const sampler = decodeOnce(v, (e) => report.decode({ ...e, arm }));
  for (const [i, target] of jumps.entries()) {
    await sleep(2500);
    sampler.take();
    // Jumps are measured from playback, so a paused player is restarted first (and that is reported).
    const wasPaused = v.paused;
    if (wasPaused) {
      log?.(`jump ${i + 1}: player was paused, restarting it first`);
      await v.play().catch(() => {});
      await sleep(500);
    }
    const before = canvas ? snapshot(v) : null;
    const ts = performance.now();
    stamps.mark(`jump ${i + 1}`, ts, target);
    const { pictureAt, movedAt, canvasAt } = await jump(v, target, ts, before, log, poll, chain);
    const { landed, dropped } = await afterJump(v, i, pictureAt, canvas, log, off.has('after'));
    report.seek({
      type: 'jump',
      arm,
      to: target,
      ms: timing(`jump ${i + 1}`, ts, pictureAt, stamps),
      advanceMs: movedAt === null ? null : Math.round(movedAt - ts),
      canvasMs: canvasAt === null ? null : Math.round(canvasAt - ts),
      landed,
      stalled: movedAt === null,
      clock,
      wasPaused,
      dropped,
    });
    if (tryNudge && pictureAt === null) await nudge(v, i, log);
  }
  await sampler.takeIfMissed(2500); // no jumps (a file that never started, or none asked for)
  // Measured: stop playing, so a finished test doesn't keep streaming.
  v.pause();
}

// The caller starts the chain and stops it (ui/sws.ts), so a stop from outside ends its callbacks too.
export async function measure(v: HTMLVideoElement, o: MeasureOptions) {
  await runTest(v, o, o.chain ?? null);
}
