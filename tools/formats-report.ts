// The format matrix's table from a finished round (#15), as Markdown rows for docs/formats.md.
//   node tools/formats-report.ts runs/NAME.jsonl     (or a banked results/…/events.jsonl.gz)
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { readStored } from '../ui/events.ts';
import { markdownRows, rows } from '../ui/formats.ts';
import { type RoundState, reduce } from '../ui/round.ts';

const [file] = process.argv.slice(2);
if (!file) throw new Error('usage: node tools/formats-report.ts runs/NAME.jsonl');
const bytes = readFileSync(file);
const events = readStored((file.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8'));
let round: RoundState | null = null;
for (const e of events) round = reduce(round, e);
if (!round) throw new Error(`${file}: no plan event, so no round`);
console.log(`Round ${round.round}\n\n${markdownRows(rows(round.tests))}`);
