// Status over a <video>: Safari's inline player freezes silently while it loads, so this says what
// it is doing, in the iOS idiom: an activity indicator on a dark material chip.
//   starting  -> "Loading video"      until the first frame
//   seeking   -> "Loading 10:00"      after a jump, until frames move at the new time
//   waiting   -> "Buffering"          when playback runs dry mid-play
//   error     -> "Can't play this video" + reason, and it stays
// Shown only after 200 ms (quick jumps never flash), then kept at least 300 ms (no flicker).
import { $ } from './dom.ts';
import { fmtClock } from './format.ts';

const SHOW_AFTER_MS = 200;
const MIN_VISIBLE_MS = 300;

type State =
  | { kind: 'starting' }
  | { kind: 'seeking'; at: number }
  | { kind: 'waiting' }
  | { kind: 'error'; reason: string };

const label = (s: State): string =>
  s.kind === 'starting'
    ? 'Loading video'
    : s.kind === 'seeking'
      ? `Loading ${fmtClock(s.at)}`
      : s.kind === 'waiting'
        ? 'Buffering'
        : "Can't play this video";

// iOS activity indicator: 8 rounded spokes, fading tail, rotating in steps.
const SPINNER = `<svg class="spinner" viewBox="0 0 24 24" aria-hidden="true">${Array.from(
  { length: 8 },
  (_, i) =>
    `<rect x="11" y="2" width="2" height="6" rx="1" transform="rotate(${i * 45} 12 12)" opacity="${(1 - i * 0.1).toFixed(2)}"/>`,
).join('')}</svg>`;
const ALERT = `<svg class="alert" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><rect x="11" y="6" width="2" height="8" rx="1"/><circle cx="12" cy="17.2" r="1.2"/></svg>`;

const MEDIA_ERRORS: Record<number, string> = {
  1: 'Loading was stopped',
  2: 'Network error',
  3: 'The video could not be decoded',
  4: 'This format is not supported',
};

export function attachPlayerStatus(v: HTMLVideoElement): { fail(reason: string): void } {
  const wrap = document.createElement('div');
  wrap.className = 'player';
  v.replaceWith(wrap);
  wrap.append(v);
  const chip = document.createElement('div');
  chip.className = 'player-status';
  chip.setAttribute('role', 'status');
  chip.innerHTML = `${SPINNER}${ALERT}<span class="label"></span><span class="reason"></span>`;
  wrap.append(chip);
  const text = $('.label', chip);
  const reason = $('.reason', chip);

  let state: State | null = { kind: 'starting' };
  let shownAt = 0;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const render = () => {
    if (!state) return;
    chip.dataset['kind'] = state.kind;
    text.textContent = label(state);
    reason.textContent = state.kind === 'error' ? state.reason : '';
  };
  const show = (next: State) => {
    if (state?.kind === 'error') return; // errors stay
    state = next;
    clearTimeout(hideTimer);
    hideTimer = undefined;
    if (chip.classList.contains('on')) return render();
    if (showTimer !== undefined) return;
    showTimer = setTimeout(
      () => {
        showTimer = undefined;
        render();
        chip.classList.add('on');
        shownAt = performance.now();
      },
      next.kind === 'error' ? 0 : SHOW_AFTER_MS,
    );
  };
  const hide = () => {
    if (!state || state.kind === 'error') return;
    clearTimeout(showTimer);
    showTimer = undefined;
    if (!chip.classList.contains('on')) {
      state = null;
      return;
    }
    const left = MIN_VISIBLE_MS - (performance.now() - shownAt);
    if (hideTimer !== undefined) return;
    hideTimer = setTimeout(
      () => {
        hideTimer = undefined;
        state = null;
        chip.classList.remove('on');
      },
      Math.max(0, left),
    );
  };

  show({ kind: 'starting' });
  v.addEventListener('seeking', () => show({ kind: 'seeking', at: v.currentTime }));
  v.addEventListener('waiting', () => {
    if (!v.seeking) show(state?.kind === 'starting' ? state : { kind: 'waiting' });
  });
  // Done only when a frame is on screen and either playing or deliberately paused.
  const settled = () => {
    if (!v.seeking && v.readyState >= 3) hide();
  };
  v.addEventListener('playing', settled);
  v.addEventListener('timeupdate', settled);
  v.addEventListener('seeked', () => {
    if (v.paused) settled();
  });
  v.addEventListener('pause', () => {
    if (!v.seeking && v.readyState >= 2) hide();
  });
  v.addEventListener('error', () => {
    const e = v.error;
    fail(e ? (MEDIA_ERRORS[e.code] ?? `Error ${e.code}`) : 'Unknown error');
  });
  function fail(why: string) {
    clearTimeout(showTimer);
    showTimer = undefined;
    clearTimeout(hideTimer);
    hideTimer = undefined;
    state = { kind: 'error', reason: why };
    render();
    chip.classList.add('on');
  }
  return { fail };
}
