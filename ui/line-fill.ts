// Animates the metro line's fills (ui/metro.ts draws them, ui/fill.ts says how far): the segment to
// the stop being measured creeps toward it, settles in when the result arrives, and a test's first
// segment fills as it starts. Each fill's progress lives here, keyed by segment, not on the element,
// so the page's re-renders (4 a second, and whenever an event lands) never restart it: sync() reads
// what each segment should be doing and picks up from where it is on screen. Its own rAF loop runs
// only while something moves; lit-html never renders per frame.
import { ARRIVE_S, creep, creepSpeed, DEPART_S, settle, settled } from './fill.ts';

type Motion =
  | { kind: 'rest'; p: number }
  | { kind: 'creep'; since: number }
  | { kind: 'settle'; from: number; speed: number; at: number; response: number; dim: number };

// A fill in transit is the line's blue at half strength, so a creep near its 85% still reads as
// not there; it comes to full strength as it settles into the station.
const TRANSIT = 0.5;

const motions = new Map<string, Motion>();
// Each shown fill with its track's length and the dots at either end (px).
let shown: { el: SVGPathElement; length: number; from: number; to: number }[] = [];
let frame = 0;
const still = window.matchMedia('(prefers-reduced-motion: reduce)');

const at = (m: Motion, now: number): number => {
  if (m.kind === 'rest') return m.p;
  if (m.kind === 'creep') return creep(now - m.since);
  return settle(m.from, m.speed, now - m.at, m.response);
};
const speed = (m: Motion, now: number): number => (m.kind === 'creep' ? creepSpeed(now - m.since) : 0);

// Reached more than this long ago (a history replayed on connect): already there, no animation.
const FRESH_MS = 1000;

// Reached. First sight (page opened mid-round, a picked test) or old news: already there. Otherwise
// pull in from where it is, at the speed it has.
function arrive(m: Motion | undefined, el: SVGPathElement, now: number): Motion {
  const reached = Number(el.dataset['at']);
  if (!m || still.matches || !(now - reached < FRESH_MS)) return { kind: 'rest', p: 1 };
  if (m.kind === 'settle' || (m.kind === 'rest' && m.p === 1)) return m;
  const response = el.dataset['depart'] ? DEPART_S : ARRIVE_S;
  const dim = m.kind === 'creep' ? TRANSIT : 1;
  return { kind: 'settle', from: at(m, now), speed: speed(m, now), at: now, response, dim };
}

// What a segment does next, given what it is doing and what the page now says it should be.
function next(m: Motion | undefined, el: SVGPathElement, now: number): Motion {
  const state = el.dataset['state'];
  const since = Number(el.dataset['since']);
  if (state === 'on') return arrive(m, el, now);
  if (state === 'creep') {
    if (still.matches) return { kind: 'rest', p: 0 };
    return m?.kind === 'creep' && m.since === since ? m : { kind: 'creep', since };
  }
  // Failed on the way: stop where it is (nothing to stop if this page never saw it move).
  if (state === 'stopped') return m ? { kind: 'rest', p: at(m, now) } : { kind: 'rest', p: 0 };
  return { kind: 'rest', p: 0 };
}

function strength(m: Motion, p: number): number {
  if (p <= 0.002) return 0;
  if (m.kind === 'creep') return TRANSIT;
  if (m.kind === 'settle') return m.dim + (1 - m.dim) * Math.min(1, (p - m.from) / Math.max(1e-6, 1 - m.from));
  return 1;
}

function paint(now: number): boolean {
  let moving = false;
  for (const { el, length, from, to } of shown) {
    const m = motions.get(el.dataset['link'] ?? '');
    if (!m) continue;
    let p = at(m, now);
    if (m.kind === 'settle' && settled(p)) {
      motions.set(el.dataset['link'] ?? '', { kind: 'rest', p: 1 });
      p = 1;
    } else if (m.kind !== 'rest') moving = true;
    // The dash is the filled share of the track between the dots (a creep's 85% stops short of the
    // next dot's edge, not its centre); its round cap is the soft edge.
    const dash = p >= 1 ? length : from + p * Math.max(0, length - from - to);
    el.style.strokeDasharray = `${dash} ${length + 2}`;
    el.style.opacity = String(strength(m, p));
  }
  return moving;
}

function loop(): void {
  frame = paint(performance.timeOrigin + performance.now()) ? requestAnimationFrame(loop) : 0;
}

// After each render: read every segment's state, carry its motion over, paint, and keep the loop
// running while anything moves.
export function sync(root: ParentNode): void {
  const now = performance.timeOrigin + performance.now();
  const els = [...root.querySelectorAll<SVGPathElement>('path.fill[data-link]')];
  shown = els.map((el) => {
    const [from = 0, to = 0] = (el.dataset['ends'] ?? '').split(' ').map(Number);
    return { el, length: el.getTotalLength(), from, to };
  });
  for (const el of els) {
    const id = el.dataset['link'] ?? '';
    motions.set(id, next(motions.get(id), el, now));
  }
  if (paint(now) && !frame) frame = requestAnimationFrame(loop);
}
