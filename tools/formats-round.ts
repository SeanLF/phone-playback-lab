// The format matrix as one round (#15): every file of ui/formats.ts on the page that fits it (Matroska through the
// Service Worker's current best, MP4 as it is on direct/index.html), through tools/run.ts. Every argument goes on to
// tools/run.ts, which needs a name and a link:
//   node tools/formats-round.ts --name formats1 --link wifi
//   node tools/formats-round.ts --name formats-desk1 --desktop 1 --sim     (desktop WebKit, LAB_PORT set)
// It prints the expanded command first. The table of the result: node tools/formats-report.ts runs/NAME.jsonl
import { spawnSync } from 'node:child_process';
import { matrixPages } from '../ui/formats.ts';

const args = ['tools/run.ts', ...process.argv.slice(2), ...matrixPages()];
console.log(`node ${args.map((a) => (/[^\w./:=,@%+-]/.test(a) ? `"${a}"` : a)).join(' ')}`);
process.exitCode = spawnSync('node', args, { stdio: 'inherit' }).status ?? 1;
