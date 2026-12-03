// The screen the remote shows between tests: a view the Mac sends on the control stream (`view` event,
// server/screens.ts), drawn by ui/view-render.ts. A message that is too big or doesn't fit the catalog is
// refused and the last good screen stays. Without the Mac, the phone draws its own offline screen.
import { parseView, type View } from './view.ts';
import { renderView } from './view-render.ts';

const OFFLINE: View = {
  part: 'stack',
  children: [
    { part: 'pill', state: 'offline', text: 'Offline' },
    { part: 'mascot', pose: 'sleep', size: 'large' },
    { part: 'text', text: 'The Mac is not answering. This page keeps trying.', tone: 'muted' },
  ],
};

export function screenView(into: HTMLElement, beacon: (line: string) => void) {
  let good: View | null = null;
  let offline = false;
  let resolveFirst!: () => void;
  // Settles at the first screen drawn, good or offline.
  const first = new Promise<void>((resolve) => {
    resolveFirst = resolve;
  });
  const draw = () => {
    const view = offline ? OFFLINE : good;
    if (!view) return;
    renderView(view, into);
    resolveFirst();
  };
  return {
    first,
    // A `view` event's data.
    apply(data: string): void {
      const r = parseView(data);
      if (!r.ok) {
        beacon(`view refused: ${r.why}`);
        return;
      }
      good = r.view;
      offline = false;
      draw();
    },
    // The control stream is lost (true) or back (false); a back stream shows the last good screen until the Mac's next view.
    offline(on: boolean): void {
      if (on === offline) return;
      offline = on;
      draw();
    },
  };
}
