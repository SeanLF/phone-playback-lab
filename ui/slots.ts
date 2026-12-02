// The phone's remote shows up to MAX_SLOTS test pages at once, one iframe per slot, stacked so each
// video stays on screen (Safari only plays visible video). A control message loads a page into one
// slot of a layout of `of` slots; the original shape, { go }, is slot 0 of 1. A page asked for with
// frame=0 runs in the remote's own document instead, alone (#34). Pure: no DOM.

export const MAX_SLOTS = 3;

export interface Go {
  go: string;
  slot?: number;
  of?: number;
}

export interface Placement {
  slot: number;
  of: number;
}

// Where a go message's page goes, or null when its slot doesn't fit its layout.
export function placement(m: Go): Placement | null {
  const slot = m.slot ?? 0,
    of = m.of ?? 1;
  const ok = Number.isInteger(slot) && Number.isInteger(of) && slot >= 0 && slot < of && of <= MAX_SLOTS;
  return ok ? { slot, of } : null;
}

// The pages that can run without an iframe: the module the remote imports for each (it exports run(), as
// ui/sws.ts does) and the Service Worker scope the remote's own document must be in, since a video's
// requests reach a Service Worker only from a document it controls.
const FRAMELESS: Record<string, { module: string; scope: string }> = {
  '/sws/index.html': { module: '/sws/test.js', scope: '/sws/' },
};

const url = (page: string) => new URL(page, 'http://lab/');

// Whether a test page asks to run without an iframe.
export const isFrameless = (page: string): boolean => url(page).searchParams.get('frame') === '0';

export type Mount = { kind: 'frame' } | { kind: 'frameless'; module: string } | { kind: 'refused'; why: string };

// How the remote at `remote` (its path) shows a go message's page placed `at`: in its iframe, in its own
// document, or not at all, saying why.
export function mount(go: string, at: Placement, remote: string): Mount {
  if (!isFrameless(go)) return { kind: 'frame' };
  const path = url(go).pathname.replace(/\/$/, '/index.html');
  const known = FRAMELESS[path];
  if (!known) return { kind: 'refused', why: `${path} can't run without an iframe; only sws/index.html can.` };
  if (at.of > 1) return { kind: 'refused', why: 'A test without an iframe runs alone, not beside other tests.' };
  if (!remote.startsWith(known.scope))
    return {
      kind: 'refused',
      why: `A test without an iframe needs the remote at ${known.scope}remote.html, where the Service Worker serves its video.`,
    };
  return { kind: 'frameless', module: known.module };
}
