// The phone's remote shows up to MAX_SLOTS test pages at once, one iframe per slot, stacked so each
// video stays on screen (Safari only plays visible video). A control message loads a page into one
// slot of a layout of `of` slots; the original shape, { go }, is slot 0 of 1. Pure: no DOM.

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
