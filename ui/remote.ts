// The phone's test remote: stays the top page so the wake lock and the event streams survive each
// test; tests load in iframes, one per slot (ui/slots.ts), stacked so every video is on screen. The
// status pill shows the round's progress (from the lab's event stream) with a ring, or the running
// test's title when no round is planned.
import { $ } from './dom.ts';
import type { Stored } from './events.ts';
import { pill } from './pill.ts';
import { finished, type RoundState, reduce } from './round.ts';
import { debug } from './send.ts';
import { type Go, placement } from './slots.ts';

const bar = $('#bar');
const msg = $('#msg');
const ring = $('#ring');
const frame = $<HTMLIFrameElement>('#f');
// The frames on screen, by slot; slot 0 is always #f. Frames past a layout's size are removed, which
// unloads their pages and stops their video.
const frames: HTMLIFrameElement[] = [frame];
function layout(of: number): void {
  for (const f of frames.splice(of)) f.remove();
  while (frames.length < of) {
    const f = frame.cloneNode(false) as HTMLIFrameElement;
    f.removeAttribute('id');
    f.removeAttribute('src');
    frame.parentElement?.append(f);
    frames.push(f);
  }
}
const beacon = (line: string) => debug('remote', line);
const status = (state: 'idle' | 'connected' | 'running' | 'done' | 'error', text: string) => {
  bar.dataset['state'] = state;
  msg.textContent = text;
};

let round: RoundState | null = null;
// A finished round's result turns back to Ready after a minute.
let readyTimer = 0;
// Shows the round's progress; false when there is no round to show.
function showProgress(): boolean {
  clearTimeout(readyTimer);
  if (!round) return false;
  const p = pill(round, Date.now());
  if (p.state === 'ready') {
    delete bar.dataset['progress'];
    bar.removeAttribute('aria-label');
    status('connected', 'Ready');
    return true;
  }
  bar.dataset['progress'] = '';
  if (p.state === 'done') {
    ring.style.setProperty('--p', '1');
    status('done', p.text);
    if (p.failed)
      msg.append(
        ' · ',
        Object.assign(document.createElement('b'), { className: 'bad', textContent: `${p.failed} failed` }),
      );
    readyTimer = window.setTimeout(showProgress, p.until - Date.now());
    bar.setAttribute('aria-label', msg.textContent ?? '');
    return true;
  }
  ring.style.setProperty('--p', String(p.fraction));
  status('running', p.text);
  bar.setAttribute('aria-label', `${p.text}, ${Math.round(p.fraction * 100)}% of the round`);
  return true;
}

let lock: WakeLockSentinel | null = null;
async function wake(): Promise<void> {
  try {
    lock = await navigator.wakeLock.request('screen');
    status('connected', 'Connected · screen stays on');
    lock.addEventListener('release', () => {
      status('error', 'Screen may lock: wake lock released');
      beacon(`wake lock released, visibility=${document.visibilityState}`);
    });
  } catch {
    // Safari grants the lock without a tap; the Start button is only the fallback if it ever refuses.
    status('error', 'No wake lock: tap Start, or set Auto-Lock to Never');
    $('#arm').hidden = false;
  }
  beacon(`wake lock ${lock ? 'on' : 'failed'}`);
}
document.addEventListener('visibilitychange', () => {
  beacon(`visibility ${document.visibilityState}`);
  if (document.visibilityState === 'visible' && lock?.released !== false) void wake();
});
$('#arm button').addEventListener('click', () => {
  $('#arm').hidden = true;
  void wake();
});
void wake();

const sameOrigin = (path: string): string => {
  const t = new URL(path, location.href);
  if (t.origin !== location.origin) throw new Error('cross-origin go refused');
  return t.href;
};
const id = new URLSearchParams(location.search).get('id') ?? (/iPhone/.test(navigator.userAgent) ? 'phone' : 'mac');
document.title = `Test remote: ${id}`;
const control = new EventSource(`ctl/events?page=remote&id=${id}`);
control.addEventListener('message', (e: MessageEvent<string>) => {
  const msg = JSON.parse(e.data) as Partial<Go>;
  const { go } = msg;
  if (go === 'reload-remote') {
    beacon('reloading');
    location.reload();
    return;
  }
  const at = go ? placement({ ...msg, go }) : null;
  if (!go || !at) return;
  // A page loaded after the round ended is not part of it: drop the round's result.
  if (round?.tests.every(finished)) {
    round = null;
    clearTimeout(readyTimer);
    delete bar.dataset['progress'];
  }
  layout(at.of);
  const target = frames[at.slot];
  if (target) target.src = sameOrigin(go);
  if (!showProgress()) status('running', 'Loading test…');
  beacon(at.of > 1 ? `go ${go} slot ${at.slot + 1} of ${at.of}` : `go ${go}`);
});
control.addEventListener('error', () => status('error', 'Disconnected from the Mac, retrying…'));
control.addEventListener('open', () => {
  if (!showProgress() && bar.dataset['state'] !== 'running') status('connected', 'Connected');
});

// The round's progress; on reconnect the server replays the round from its plan, so this rebuilds.
const lab = new EventSource('events');
lab.addEventListener('message', (e: MessageEvent<string>) => {
  round = reduce(round, JSON.parse(e.data) as Stored);
  showProgress();
});

// Without a round, show the test by its own title; pages may refine it after loading.
frame.addEventListener('load', () => {
  const show = () => {
    const t = frame.contentDocument?.title;
    if (t && !round) status('running', t);
  };
  show();
  setTimeout(show, 1500);
});
