// The screen the remote shows between tests: a json-render spec the Mac sends on the control stream (`view` event,
// server/screens.ts), drawn by React into #view (ui/view-registry.tsx). A message that is too big or doesn't fit
// the catalog is refused and the last good screen stays. Without the Mac, the phone draws its own offline screen.
// stop() unmounts the React root, so a swapped-out app leaves nothing behind.

import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { view } from './view-registry.tsx';
import { parseSpec, type ScreenSpec } from './view-spec.ts';

const OFFLINE: ScreenSpec = {
  root: 'screen',
  elements: {
    screen: {
      type: 'Stack',
      props: { direction: 'vertical', gap: 'md', align: 'center' },
      children: ['pill', 'panda', 'line'],
    },
    pill: { type: 'Badge', props: { text: 'Offline', status: 'offline' }, children: [] },
    panda: { type: 'Mascot', props: { pose: 'sleep', size: 'large' }, children: [] },
    line: {
      type: 'Text',
      props: { text: 'The Mac is not answering. This page keeps trying.', tone: 'muted' },
      children: [],
    },
  },
};

// React 19 listens for `selectionchange` on the document when a root is made, once per copy of React (the marker it
// checks is a random key per copy), and its unmount never removes that listener. An app swap loads a new copy, so each
// swap would leave the old copy, and the old app's bundle behind it, alive on the document. The listener is caught as
// the root is made and removed with it (tools/check-remote-swap.ts counts what a swap leaves).
function rootOn(into: HTMLElement): { root: Root; release: () => void } {
  const caught: [string, EventListenerOrEventListenerObject, boolean | AddEventListenerOptions | undefined][] = [];
  const add = document.addEventListener;
  document.addEventListener = (
    type: string,
    fn: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => {
    caught.push([type, fn, options]);
    add.call(document, type, fn, options);
  };
  try {
    return {
      root: createRoot(into),
      release: () => {
        for (const [type, fn, options] of caught) document.removeEventListener(type, fn, options);
      },
    };
  } finally {
    document.addEventListener = add;
  }
}

export function screenView(into: HTMLElement, beacon: (line: string) => void) {
  const { root, release } = rootOn(into);
  let good: ScreenSpec | null = null;
  let offline = false;
  let resolveFirst!: () => void;
  // Settles at the first screen drawn, good or offline.
  const first = new Promise<void>((resolve) => {
    resolveFirst = resolve;
  });
  // Draws a spec; false when React throws (it unmounts the whole tree when a render fails, so the screen is empty).
  const render = (spec: ScreenSpec): boolean => {
    try {
      // Committed now, not at React's next tick: the skeleton lifts once a screen is in the document.
      flushSync(() => root.render(view(spec)));
      return true;
    } catch (e) {
      beacon(`view failed to draw: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  };
  const draw = () => {
    const spec = offline ? OFFLINE : good;
    if (!spec) return;
    if (render(spec)) resolveFirst();
  };
  return {
    first,
    // A `view` event's data.
    apply(data: string): void {
      const r = parseSpec(data);
      if (!r.ok) {
        beacon(`view refused: ${r.why}`);
        return;
      }
      // The new spec becomes the last good one only once it has drawn; if not, the previous screen is drawn again.
      if (!render(r.spec)) {
        draw();
        return;
      }
      good = r.spec;
      offline = false;
      resolveFirst();
    },
    // The control stream is lost (true) or back (false); a back stream shows the last good screen until the Mac's next view.
    offline(on: boolean): void {
      if (on === offline) return;
      offline = on;
      draw();
    },
    stop: () => {
      root.unmount();
      release();
    },
  };
}
