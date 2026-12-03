// The phone's between-tests screens, described by the Mac as json-render specs (ui/view-spec.ts) and drawn by the
// remote app (ui/remote-view.ts): a pill saying where the round is, and the red panda posed by the round's state.
// Pure: times are epoch ms. `since` is when the Mac started listening, the clock for sleep when no round is known
// (ui/mood.ts). The pill and the panda keep their own clocks: a finished round's result
// stays on the pill for a minute (ui/pill.ts) and the panda cheers or worries for ten (ui/mood.ts).
import type { Stored } from '../ui/events.ts';
import { mood } from '../ui/mood.ts';
import { pill } from '../ui/pill.ts';
import { type RoundState, reduce } from '../ui/round.ts';
import type { ScreenSpec } from '../ui/view-spec.ts';

type Status = 'ready' | 'testing' | 'done' | 'failed';

// The pill: what the round says, as a Badge. Its dot says the state: running, done or failed.
function pillPart(round: RoundState | null, now: number): { text: string; status: Status; until: number | null } {
  const p = round && pill(round, now);
  if (p?.state === 'running') return { text: p.text, status: 'testing', until: null };
  if (p?.state === 'done') return { text: p.text, status: p.failed ? 'failed' : 'done', until: p.until };
  return { text: 'Ready', status: 'ready', until: null };
}

interface Screen {
  spec: ScreenSpec;
  // When the screen next changes by itself (null: only a new event changes it).
  until: number | null;
}

function screen(round: RoundState | null, now: number, since: number): Screen {
  const p = pillPart(round, now);
  const m = mood(round, now, since);
  const spec: ScreenSpec = {
    root: 'screen',
    elements: {
      screen: {
        type: 'Stack',
        props: { direction: 'vertical', gap: 'md', align: 'center' },
        // No line under the panda: it could only repeat the pill, which already says the state and any failures.
        children: ['pill', 'panda'],
      },
      pill: { type: 'Badge', props: { text: p.text, status: p.status }, children: [] },
      panda: { type: 'Mascot', props: { pose: m.pose, size: 'large' }, children: [] },
    },
  };
  const times = [p.until, m.until].filter((t) => t !== null);
  return { spec, until: times.length ? Math.min(...times) : null };
}

export const screenFor = (round: RoundState | null, now: number, since: number): ScreenSpec =>
  screen(round, now, since).spec;

// The longest a timer may wait (setTimeout's limit is 2^31 - 1 ms).
const MAX_WAIT_MS = 2 ** 31 - 1;

// Folds the lab's events into the round and calls `push` with the screen's JSON whenever it changes: after an
// event, and when a clock changes it by itself (the pill turning Ready, the panda going to sleep).
export function screens(push: (json: string) => void, since = Date.now()) {
  let round: RoundState | null = null;
  let last = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    clearTimeout(timer);
    const now = Date.now();
    const s = screen(round, now, since);
    const json = JSON.stringify(s.spec);
    if (json !== last) {
      last = json;
      push(json);
    }
    if (s.until !== null) timer = setTimeout(refresh, Math.min(Math.max(s.until - now, 0) + 1, MAX_WAIT_MS)).unref();
  };
  return {
    observe(e: Stored) {
      round = reduce(round, e);
      refresh();
    },
    // The screen now, as JSON.
    current: () => JSON.stringify(screenFor(round, Date.now(), since)),
  };
}
