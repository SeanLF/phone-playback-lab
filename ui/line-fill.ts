// Animates the metro line's fills (ui/metro.ts draws them, ui/fill.ts says how far): the segment to
// the stop being measured creeps toward it, settles in when the result arrives, and a test's first
// segment fills as it starts. Each fill's progress lives here, keyed by segment, not on the element,
// so page renders never restart it: sync() reads
// what each segment should be doing and picks up from where it is on screen. Its own rAF loop runs
// only while something moves; lit-html never renders per frame.
import { ARRIVE_S, creep, creepSpeed, DEPART_S, settle, settled } from './fill.ts';

type Motion =
  | { kind: 'rest'; p: number }
  | { kind: 'creep'; since: number }
  | { kind: 'settle'; from: number; speed: number; at: number; response: number };

const motions = new Map<string, Motion>();
// Each shown fill with its track's length and the dots at either end (px).
interface Segment {
  el: SVGPathElement;
  length: number;
  from: number;
  to: number;
  last?: number;
}
let shown: Segment[] = [];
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
  return { kind: 'settle', from: at(m, now), speed: speed(m, now), at: now, response };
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
  // A failure is a finished measurement, including when the page opens after it happened.
  if (state === 'stopped') return { kind: 'rest', p: 1 };
  return { kind: 'rest', p: 0 };
}

function paintSegment(segment: Segment, p: number): void {
  if (segment.last === p) return;
  segment.last = p;
  const { el, length, from, to } = segment;
  // The dash fills the track between the edges of the dots. Its cap softens the leading edge.
  const dash = p >= 1 ? length : from + p * Math.max(0, length - from - to);
  el.style.strokeDasharray = `${dash} ${length}`;
  el.style.opacity = p > 0.002 ? '1' : '0';
}

function paint(now: number): boolean {
  let moving = false;
  for (const segment of shown) {
    const id = segment.el.dataset['link'] ?? '';
    const m = motions.get(id);
    if (!m) continue;
    let p = at(m, now);
    if (m.kind === 'settle' && settled(p)) {
      motions.set(id, { kind: 'rest', p: 1 });
      p = 1;
    } else if (m.kind !== 'rest') moving = true;
    paintSegment(segment, p);
  }
  return moving;
}

function loop(): void {
  frame = paint(performance.timeOrigin + performance.now()) ? requestAnimationFrame(loop) : 0;
}

// After the track changes: read every segment's state, carry its motion over, paint, and keep the loop
// running while anything moves.
export function sync(root: ParentNode): void {
  const now = performance.timeOrigin + performance.now();
  const els = [...root.querySelectorAll<SVGPathElement>('path.fill[data-link]')];
  const first = els[0];
  const halfStroke = first ? Number.parseFloat(getComputedStyle(first).strokeWidth) / 2 : 0;
  shown = els.map((el) => {
    const [from = 0, to = 0] = (el.dataset['ends'] ?? '').split(' ').map(Number);
    return { el, length: el.getTotalLength(), from: from + halfStroke, to: to + halfStroke };
  });
  updateMotion(now);
}

function updateMotion(now: number): void {
  for (const { el } of shown) {
    const id = el.dataset['link'] ?? '';
    motions.set(id, next(motions.get(id), el, now));
  }
  if (paint(now) && !frame) frame = requestAnimationFrame(loop);
}

still.addEventListener('change', () => updateMotion(performance.timeOrigin + performance.now()));
