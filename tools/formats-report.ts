// The format matrix's table from a finished round (#15), as Markdown rows for docs/formats.md.
//   node tools/formats-report.ts runs/NAME.jsonl [--media-log FILE]
//   --media-log: Safari's media log of the same round (tools/media-log.ts; .gz or plain): the sound evidence.
//   Without it the sound is the audio track count.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { readStored } from '../ui/events.ts';
import { markdownRows, matrixTests, playersFromLog, readMediaLog, rows, soundByTest } from '../ui/formats.ts';
import { type RoundState, reduce } from '../ui/round.ts';

const USAGE = 'usage: node tools/formats-report.ts runs/NAME.jsonl [--media-log FILE]';
const args = process.argv.slice(2);
const isMediaFlag = (a: string, i: number) => a === '--media-log' || args[i - 1] === '--media-log';
const [file] = args.filter((a, i) => !isMediaFlag(a, i));
if (!file) throw new Error(USAGE);
const mediaAt = args.indexOf('--media-log');
const mediaFile = mediaAt === -1 ? undefined : args[mediaAt + 1];
if (mediaAt !== -1 && !mediaFile) throw new Error(USAGE);

const text = (path: string) => {
  const bytes = readFileSync(path);
  return (path.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8');
};

const events = readStored(text(file));
let round: RoundState | null = null;
for (const e of events) round = reduce(round, e);
if (!round) throw new Error(`${file}: no plan event, so no round`);

const tests = matrixTests(round.tests);
const sound = mediaFile
  ? soundByTest(
      playersFromLog(readMediaLog(text(mediaFile))),
      tests.map((m) => m.test.status === 'failed'),
    )
  : null;
const rs = rows(round.tests, sound?.sounds);
console.log(`Round ${round.round}\n`);
if (sound?.note) console.log(`${sound.note}\n`);
console.log(markdownRows(rs));
