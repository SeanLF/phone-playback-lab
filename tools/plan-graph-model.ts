export interface Issue {
  number: number;
  title: string;
  state: 'OPEN' | 'CLOSED';
  blockedBy: number[];
  statusColor: string | null;
}

type WavedIssue = Issue & { wave: number };

export function computeWaves(issues: readonly Issue[]): WavedIssue[] {
  const open = issues.filter(({ state }) => state === 'OPEN');
  const numbers = new Set(open.map(({ number }) => number));
  const graph = open.map((issue) => ({
    ...issue,
    blockedBy: [...new Set(issue.blockedBy.filter((number) => numbers.has(number)))].sort((a, b) => a - b),
  }));
  const blockers = new Map(graph.map(({ number, blockedBy }) => [number, blockedBy]));
  const waves = new Map<number, number>();
  const visiting = new Set<number>();

  function waveOf(number: number): number {
    const known = waves.get(number);
    if (known !== undefined) return known;
    if (visiting.has(number)) {
      const cycle = [...visiting];
      throw new Error(
        `Open dependency cycle: ${[...cycle.slice(cycle.indexOf(number)), number].map((n) => `#${n}`).join(' → ')}`,
      );
    }
    visiting.add(number);
    let wave = 1;
    for (const blocker of blockers.get(number) ?? []) wave = Math.max(wave, 1 + waveOf(blocker));
    visiting.delete(number);
    waves.set(number, wave);
    return wave;
  }

  return graph
    .map((issue) => ({ ...issue, wave: waveOf(issue.number) }))
    .sort((a, b) => a.wave - b.wave || a.number - b.number);
}

const statusFills: ReadonlyMap<string, string> = new Map([
  ['GRAY', '#e2e8f0'],
  ['BLUE', '#bfdbfe'],
  ['GREEN', '#bbf7d0'],
  ['YELLOW', '#fef08a'],
  ['ORANGE', '#fed7aa'],
  ['RED', '#fecaca'],
  ['PINK', '#fbcfe8'],
  ['PURPLE', '#e9d5ff'],
]);

function escapeTitle(title: string): string {
  // Mermaid uses #NN; entities. Keep the title on one line inside the quoted label and Markdown fence.
  return title.replace(/\s+/gu, ' ').replace(/["`&<>#%]/gu, (character) => `#${character.charCodeAt(0)};`);
}

export function renderPlan(issues: readonly WavedIssue[]): string {
  if (!issues.length) return 'No open issues.\n';
  const lines = ['```mermaid', 'flowchart TD'];
  let currentWave = 0;
  for (const { wave, number, title } of issues) {
    if (wave !== currentWave) {
      if (currentWave) lines.push('  end');
      lines.push(`  subgraph wave${wave}["Wave ${wave}"]`);
      currentWave = wave;
    }
    lines.push(`    i${number}["#${number} ${escapeTitle(title)}"]`);
  }
  lines.push('  end');

  for (const { number, blockedBy, statusColor } of issues) {
    for (const blocker of blockedBy) lines.push(`  i${blocker} --> i${number}`);
    const fill = (statusColor && statusFills.get(statusColor)) || '#ffffff';
    lines.push(`  style i${number} fill:${fill},stroke:#475569,color:#111827`);
  }
  return [...lines, '```', ''].join('\n');
}
