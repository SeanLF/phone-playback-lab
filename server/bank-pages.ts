// What the /results/ page shows, derived from the bank (server/bank.ts) at build time (rolldown.config.ts)
// and after each banked round: every round newest first, pools of rounds whose numbers may be combined,
// and the settled findings from results/FINDINGS.md. Writes www/results/bank.json, and each round's
// comparison data as www/data/<id>.json (/compare/?data=<id>).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Dataset, Row } from '../ui/data.ts';
import type { Bank, BankRound, Finding, Pool } from '../ui/results-data.ts';
import { type BankEntry, readBank } from './bank.ts';
import { rowsFromEvents, summarize } from './results.ts';

export interface Derived {
  round: BankRound;
  rows: Row[];
}

// Each distinct jump plan the round's tests made, in the order first seen.
const jumpPlans = (e: BankEntry): number[][] => {
  const plans = new Map<string, number[]>();
  for (const x of e.events) if (x.type === 'startup') plans.set(JSON.stringify(x.jumps), x.jumps);
  return [...plans.values()];
};

// Rounds pool only with the same media bytes, the same link (and simulated settings) and the same jump
// plans: a jump's time depends on where it lands, so different plans aren't the same measurement.
const poolKey = (r: BankRound): string =>
  JSON.stringify([
    r.meta.media.map((m) => m.sha256).sort(),
    r.meta.link,
    r.meta.sim,
    r.jumps.map((j) => JSON.stringify(j)).sort(),
  ]);

const newestFirst = (ds: Derived[]) => [...ds].sort((a, b) => b.round.meta.started.localeCompare(a.round.meta.started));

// Pools of two rounds or more, the pool with the newest round first.
export function pools(derived: Derived[]): Pool[] {
  const groups = new Map<string, Derived[]>();
  for (const d of newestFirst(derived)) {
    const key = poolKey(d.round);
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  return [...groups].flatMap(([key, ds]): Pool[] => {
    const { meta, jumps } = (ds[0] as Derived).round;
    if (ds.length < 2) return [];
    const rows = ds.flatMap((d) => d.rows);
    return [
      {
        key,
        link: meta.link,
        sim: meta.sim,
        media: meta.media,
        jumps,
        rounds: ds.map((d) => d.round.id),
        summary: summarize(rows),
      },
    ];
  });
}

// results/FINDINGS.md: each finding is a list item ending "Rounds: <id>, <id>".
export function findings(markdown: string): Finding[] {
  return markdown.split('\n').flatMap((line) => {
    const m = /^- (.+?)\s*Rounds: ([\w.,\s-]+)$/.exec(line.trimEnd());
    return m?.[1] && m[2] ? [{ text: m[1], rounds: m[2].split(',').map((s) => s.trim()) }] : [];
  });
}

function deriveBank(results: string): { bank: Bank; data: Map<string, Dataset> } {
  const derived = readBank(results).map((e): Derived => {
    const rows = rowsFromEvents(e.events);
    return { round: { id: e.id, meta: e.meta, jumps: jumpPlans(e), summary: summarize(rows) }, rows };
  });
  const md = join(results, 'FINDINGS.md');
  const bank: Bank = {
    rounds: newestFirst(derived).map((d) => d.round),
    pools: pools(derived),
    findings: existsSync(md) ? findings(readFileSync(md, 'utf8')) : [],
  };
  const data = new Map(
    derived.map((d) => [
      d.round.id,
      { label: d.round.meta.label, source: `results/${d.round.id}/events.jsonl.gz`, rows: d.rows },
    ]),
  );
  return { bank, data };
}

// Writes the page's data into www/: results/bank.json, and data/<id>.json per round.
export function writeBankPages(results: string, www: string): Bank {
  const { bank, data } = deriveBank(results);
  mkdirSync(join(www, 'results'), { recursive: true });
  mkdirSync(join(www, 'data'), { recursive: true });
  writeFileSync(join(www, 'results', 'bank.json'), JSON.stringify(bank));
  for (const [id, d] of data) writeFileSync(join(www, 'data', `${id}.json`), JSON.stringify(d, null, 1));
  return bank;
}
