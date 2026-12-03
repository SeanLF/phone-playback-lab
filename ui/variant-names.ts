// Names variants by what sets them apart, and says what they share once. A variant's label is its parts
// joined with ", " (ui/arms.ts); a round's pages show the shared parts in one line and each variant by its
// own parts. Pure: no DOM.

export interface VariantNames {
  // The parts every variant has, in the first label's order.
  shared: string[];
  // Each label's short name.
  names: Map<string, string>;
}

const SEPARATOR = ', ';
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function variantNames(labels: readonly string[]): VariantNames {
  const unique = [...new Set(labels)];
  if (unique.length < 2) return { shared: [], names: new Map(unique.map((l) => [l, l])) };
  const parts = new Map(unique.map((l) => [l, l.split(SEPARATOR)]));
  const lists = [...parts.values()];
  const shared = (lists[0] ?? []).filter((p) => lists.every((l) => l.includes(p)));
  const distinct = new Map(unique.map((l) => [l, (parts.get(l) ?? []).filter((p) => !shared.includes(p))]));
  const names = new Map<string, string>();
  for (const [label, own] of distinct) {
    if (own.length) {
      names.set(label, capital(own.join(SEPARATOR)));
      continue;
    }
    const others = new Set<string>();
    for (const [other, theirs] of distinct) if (other !== label) for (const p of theirs) others.add(p);
    names.set(label, `Without ${[...others].join(' or ')}`);
  }
  return { shared, names };
}

// "All tests: Safari, exact ranges", or '' when the variants share nothing.
export const sharedLine = (shared: readonly string[]): string =>
  shared.length ? `All tests: ${shared.join(SEPARATOR)}` : '';
