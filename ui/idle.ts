// The phone's idle page, shown in the remote between rounds: the lab's red panda posed by the round's
// state (ui/mood.ts, from the lab's event stream) and one line saying what that state is. While idle
// it blinks now and then; poses cross-fade, and with reduced motion they swap and it doesn't blink.
import { $ } from './dom.ts';
import type { Stored } from './events.ts';
import { type Mood, mood, type Pose } from './mood.ts';
import { type RoundState, reduce } from './round.ts';

const say = $('#say');
const blink = $<HTMLImageElement>('#stage .blink');
const poses = new Map(
  [...document.querySelectorAll<HTMLImageElement>('#stage img[data-pose]')].map((img) => [img.dataset['pose'], img]),
);
const still = matchMedia('(prefers-reduced-motion: reduce)');
const since = Date.now();

const LINE: Record<Pose, string> = {
  measuring: 'Testing',
  cheer: 'Round done',
  worried: 'Round done',
  idle: 'Ready',
  sleep: 'Ready',
};

let round: RoundState | null = null;
let shown: Mood | null = null;
let changeTimer = 0;
let blinkTimer = 0;

function show(m: Mood): void {
  for (const [pose, img] of poses) img.classList.toggle('on', pose === m.pose);
  if (shown?.pose === m.pose && shown.failed === m.failed) return;
  const line = LINE[m.pose];
  say.textContent = line;
  if (m.failed)
    say.append(
      ' · ',
      Object.assign(document.createElement('b'), { className: 'bad', textContent: `${m.failed} failed` }),
    );
  document.title = say.textContent ?? line;
}

// A blink every 3 to 6 s, the eyes shut for about 150 ms; only while idle and motion is welcome.
function blinking(on: boolean): void {
  clearTimeout(blinkTimer);
  blink.classList.remove('on');
  blinkTimer = 0;
  if (!on) return;
  blinkTimer = window.setTimeout(
    () => {
      blink.classList.add('on');
      blinkTimer = window.setTimeout(() => blinking(true), 150);
    },
    3000 + Math.random() * 3000,
  );
}

function render(): void {
  clearTimeout(changeTimer);
  const m = mood(round, Date.now(), since);
  const wasIdle = shown?.pose === 'idle';
  show(m);
  shown = m;
  if (m.until !== null) changeTimer = window.setTimeout(render, Math.max(0, m.until - Date.now()));
  const blinks = m.pose === 'idle' && !still.matches;
  // A re-render that leaves it idle keeps the blink rhythm going.
  if (!(blinks && wasIdle && blinkTimer)) blinking(blinks);
}

// On connect the server replays the current round; draw once it has, so the page doesn't flash the
// no-round pose first. Until then nothing shows.
let started = false;
let startTimer = window.setTimeout(start, 600);
function start(): void {
  started = true;
  render();
}

const lab = new EventSource('events');
lab.addEventListener('message', (e: MessageEvent<string>) => {
  round = reduce(round, JSON.parse(e.data) as Stored);
  if (started) render();
  else {
    clearTimeout(startTimer);
    startTimer = window.setTimeout(start, 100);
  }
});
// Timers stall while the screen is off; catch up on return. Reduced motion can change at any time.
document.addEventListener('visibilitychange', () => {
  if (started && document.visibilityState === 'visible') render();
});
still.addEventListener('change', () => {
  if (started) render();
});
