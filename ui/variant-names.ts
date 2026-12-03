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

// Names that collide (the same parts in another order or repeated, or a name equal to another's label) fall back
// to the full label. Full labels are distinct, so each pass leaves fewer colliding names.
function withoutClashes(names: Map<string, string>): Map<string, string> {
  for (;;) {
    const count = new Map<string, number>();
    for (const n of names.values()) count.set(n, (count.get(n) ?? 0) + 1);
    const clash = [...names].filter(([l, n]) => (count.get(n) ?? 0) > 1 && n !== l);
    if (!clash.length) return names;
    for (const [l] of clash) names.set(l, l);
  }
}

// A variant's name from its own parts; one with none is named by what the others have; with nothing to say, its label.
function nameOf(label: string, own: string[], distinct: ReadonlyMap<string, string[]>): string {
  if (own.length) return capital(own.join(SEPARATOR));
  const others = new Set([...distinct].filter(([l]) => l !== label).flatMap(([, theirs]) => theirs));
  return others.size ? `Without ${[...others].join(' or ')}` : label;
}

export function variantNames(labels: readonly string[]): VariantNames {
  const unique = [...new Set(labels)];
  if (unique.length < 2) return { shared: [], names: new Map(unique.map((l) => [l, l])) };
  // A part counts once per label, whatever its order or repeats.
  const parts = new Map(unique.map((l) => [l, [...new Set(l.split(SEPARATOR))]]));
  const lists = [...parts.values()];
  const shared = (lists[0] ?? []).filter((p) => lists.every((l) => l.includes(p)));
  const distinct = new Map(unique.map((l) => [l, (parts.get(l) ?? []).filter((p) => !shared.includes(p))]));
  const names = new Map<string, string>();
  for (const [label, own] of distinct) names.set(label, nameOf(label, own, distinct));
  return { shared, names: withoutClashes(names) };
}

// "All tests: Safari, exact ranges", or '' when the variants share nothing.
export const sharedLine = (shared: readonly string[]): string =>
  shared.length ? `All tests: ${shared.join(SEPARATOR)}` : '';

// Charts label their rows by variant only when there is more than one; a lone variant is already named by the
// page's title, so the label would state it twice.
export const labelsVariants = (variantCount: number): boolean => variantCount > 1;
