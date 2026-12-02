// A determinate loading ring over a video while a start or a jump loads: how much of what the player waits for
// has arrived, and about how long is left ("62% · about 1.4 s"); "Waiting for the network" before the first
// byte. Nothing else. It appears only after 300 ms (fast jumps never flash) and fades out once frames move.
// The numbers come from a LoadProgress (ui/load-progress.ts) fed by the Service Worker's messages; the ring
// reads it four times a second while it shows. Styles: www/sw-stats.css.
import { html, nothing, render, svg } from 'lit-html';
import type { LoadProgress, LoadView } from './load-progress.ts';

const SHOW_AFTER_MS = 300;
const TICK_MS = 250;
const R = 9; // ring radius in a 24-unit box; the stroke is 2.5 units
const C = 2 * Math.PI * R;

const secs = (ms: number) => (ms < 9_500 ? (ms / 1000).toFixed(1) : String(Math.round(ms / 1000)));

/** The ring's words for a view: plain, short, and never more certain than the numbers. */
export function ringLabel(v: LoadView): string {
  if (v.phase === 'waiting for first byte') return 'Waiting for the network';
  const pct = `${Math.floor(v.fraction * 100)}%`;
  if (v.fraction >= 1 || v.etaMs === null) return pct;
  return `${pct} · about ${secs(Math.max(100, v.etaMs))} s`;
}

const view = (v: LoadView) => {
  const waiting = v.phase === 'waiting for first byte';
  const pct = Math.floor(v.fraction * 100);
  return html`<svg class="ring" viewBox="0 0 24 24" aria-hidden="true">
      <circle class="track" cx="12" cy="12" r=${R} />
      ${
        waiting
          ? // No progress to show yet, only that something is under way: a short arc going round.
            svg`<circle class="seek" cx="12" cy="12" r=${R} stroke-dasharray=${`${C / 5} ${C}`} />`
          : // At 0 the arc's round cap would still show as a dot at 12 o'clock.
            v.fraction > 0
            ? svg`<circle class="arc" cx="12" cy="12" r=${R} stroke-dasharray=${C}
              stroke-dashoffset=${C * (1 - v.fraction)} transform="rotate(-90 12 12)" />`
            : nothing
      }
    </svg>
    <span class="label" role="progressbar" aria-valuemin="0" aria-valuemax="100"
      aria-valuenow=${waiting ? 0 : pct} aria-valuetext=${ringLabel(v)}>${ringLabel(v)}</span>`;
};

export interface LoadRing {
  /** A start or a jump began: show the ring if it is still loading in 300 ms. */
  begin(): void;
  /** The picture is moving: fade out (or never show). */
  end(): void;
  readonly el: HTMLElement;
}

/**
 * The ring inside `host` (positioned), reading `model` at `clock()` (timeOrigin-based ms, the same clock as the
 * Service Worker's messages). A clock can be frozen for screenshots.
 */
export function mountLoadRing(
  host: HTMLElement,
  model: Pick<LoadProgress, 'view'>,
  clock: () => number = () => performance.timeOrigin + performance.now(),
): LoadRing {
  const el = document.createElement('div');
  el.className = 'load-ring';
  el.setAttribute('role', 'status');
  host.append(el);
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let tick: ReturnType<typeof setInterval> | undefined;
  const paint = () => {
    const v = model.view(clock());
    if (v) render(view(v), el);
  };
  const stop = () => {
    clearTimeout(showTimer);
    clearInterval(tick);
    showTimer = tick = undefined;
  };
  return {
    el,
    begin() {
      stop();
      el.classList.remove('on');
      render(nothing, el); // a fresh arc: the last jump's must not wind back down
      showTimer = setTimeout(() => {
        paint();
        el.classList.add('on');
        tick = setInterval(paint, TICK_MS);
      }, SHOW_AFTER_MS);
    },
    end() {
      stop();
      el.classList.remove('on');
    },
  };
}

/**
 * @public (wired into ui/sws.ts in a later step)
 * Drives a ring and its model from a <video>: the load and every jump begin it, frames moving end it.
 * Returns the ring; feed the model the Service Worker's messages separately.
 */
export function attachLoadRing(v: HTMLVideoElement, model: LoadProgress, clock?: () => number): LoadRing {
  let host = v.parentElement;
  if (!host?.classList.contains('player')) {
    host = document.createElement('div');
    host.className = 'player';
    v.replaceWith(host);
    host.append(v);
  }
  const now = clock ?? (() => performance.timeOrigin + performance.now());
  const ring = mountLoadRing(host, model, now);
  let active = false;
  const begin = () => {
    active = true;
    model.start(v.currentTime, now());
    ring.begin();
  };
  const end = () => {
    if (!active) return;
    active = false;
    model.end();
    ring.end();
  };
  begin();
  v.addEventListener('seeking', begin);
  // 'playing' after a stall; a jump that never ran dry fires no 'playing', only timeupdates at the new time.
  const moving = () => {
    if (!v.seeking && v.readyState >= 3) end();
  };
  v.addEventListener('playing', moving);
  v.addEventListener('timeupdate', moving);
  // A jump while paused never fires 'playing': its picture is up once the seek completes with a frame.
  v.addEventListener('seeked', () => {
    if (v.paused && v.readyState >= 2) end();
  });
  v.addEventListener('error', end);
  return ring;
}
