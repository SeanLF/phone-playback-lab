// Shortens each station's name on the metro line so it ends 16 px before the nearest number of its row.
// The full text is in the name's data-full attribute, where the page reads it from; the <title> holds the full variant label. The widths are
// measured on the page's own text, so this runs after each render and again on resize (ui/run.ts).
const GAP = 16;
const SVG = 'http://www.w3.org/2000/svg';

// Words first: cut at the last space that fits, then add an ellipsis. Returns the text to show per station id.
export function fitNames(root: Element): Map<string, string> {
  const trims = new Map<string, string>();
  for (const row of root.querySelectorAll<SVGGElement>('.station[data-id]')) {
    const name = row.querySelector<SVGTextElement>('text.name');
    const full = name?.dataset['full'];
    if (!name || !full) continue;
    const edges = [...row.querySelectorAll<SVGTextElement>('text.num')]
      .map((n) => n.getBBox())
      .filter((b) => b.width > 0)
      .map((b) => b.x);
    if (!edges.length) continue;
    const short = fitText(name, full, Math.min(...edges) - GAP);
    if (short !== null) trims.set(row.dataset['id'] ?? '', short);
  }
  return trims;
}

export const sameFit = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean =>
  a.size === b.size && [...a].every(([id, text]) => b.get(id) === text);

// null when the full name already ends inside `room`; else the longest word-cut text with an ellipsis that does.
function fitText(name: SVGTextElement, full: string, room: number): string | null {
  const x = Number(name.getAttribute('x'));
  // A probe in the same group takes the same font as the name; it is removed before this returns.
  const probe = document.createElementNS(SVG, 'text');
  probe.setAttribute('class', 'name');
  name.after(probe);
  const ends = (s: string) => {
    probe.textContent = s;
    return x + probe.getComputedTextLength() <= room;
  };
  // Keeps `k` characters, backed up to a word boundary, and an ellipsis.
  const cut = (k: number) => {
    const at = full.lastIndexOf(' ', k);
    return `${full.slice(0, at > 0 ? at : k).trimEnd()}…`;
  };
  try {
    if (ends(full)) return null;
    // Invariant: cut(lo) fits. Cut(0) is the bare ellipsis, the least text that can be shown.
    let lo = 0;
    let hi = full.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (ends(cut(mid))) lo = mid;
      else hi = mid - 1;
    }
    return cut(lo);
  } finally {
    probe.remove();
  }
}
