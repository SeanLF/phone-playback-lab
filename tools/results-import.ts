// Banks a round recorded before the bank existed (runs/<name>.jsonl) into results/ (server/bank.ts), then
// rewrites the /results/ page's data. The server banks every new round by itself; this is for the rest.
//   node tools/results-import.ts --link sim|wifi|cellular [--device iPhone|other] [--www DIR] runs/NAME.jsonl ...
// --www: where the media files it played are (default www/; an agent worktree has none of its own).
// Refused: a round from before PRIVATE_FILE_UNTIL (measured on the earlier private file), and a round
// whose media file changed after it ran (the hash of what it played is then unknown). Its commit is not
// recorded.
import { readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as v from 'valibot';
import { bankRound, mediaOf, PRIVATE_FILE_UNTIL } from '../server/bank.ts';
import { writeBankPages } from '../server/bank-pages.ts';
import { SIM } from '../server/runner.ts';
import { readStored } from '../ui/events.ts';
import { LinkKind, Meta } from '../ui/results-data.ts';

const repo = fileURLToPath(new URL('..', import.meta.url));
const { values: opt, positionals: files } = parseArgs({
  allowPositionals: true,
  options: {
    link: { type: 'string' },
    device: { type: 'string', default: 'iPhone' },
    www: { type: 'string', default: join(repo, 'www') },
  },
});
const paths = { results: join(repo, 'results'), www: opt.www, manifest: join(repo, 'media/manifest.json') };
const link = v.parse(LinkKind, opt.link);
const device = v.parse(Meta.entries.device, opt.device);
if (files.length === 0)
  throw new Error('usage: node tools/results-import.ts --link sim|wifi|cellular runs/NAME.jsonl ...');

for (const file of files) {
  const events = readStored(readFileSync(file, 'utf8'));
  const plan = events[0];
  if (plan?.type !== 'plan') throw new Error(`${file}: no plan first`);
  if (plan.at < PRIVATE_FILE_UNTIL)
    throw new Error(`${file}: ran before ${PRIVATE_FILE_UNTIL}, on the earlier private file`);
  for (const m of mediaOf(events)) {
    const changed = statSync(join(paths.www, m)).mtime.toISOString();
    if (changed > plan.at) throw new Error(`${file}: www/${m} changed at ${changed}, after the round started`);
  }
  const r = await bankRound(paths, {
    name: plan.round,
    label: plan.label,
    events,
    link,
    sim: link === 'sim' ? SIM : null,
    commit: null,
    device,
  });
  console.log(`${basename(file)}: ${r.ok ? `results/${r.id}` : `not banked: ${r.why}`}`);
}
writeBankPages(paths.results, join(repo, 'www'));
