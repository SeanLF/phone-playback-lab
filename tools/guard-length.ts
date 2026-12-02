// No source file above 300 lines: past that, split it.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const MAX = 300;
const files = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '*.ts', '*.css', '*.html'],
  { encoding: 'utf8' },
)
  .split('\n')
  // --cached still lists files deleted but not yet staged.
  .filter((f) => existsSync(f))
  .filter((f) => f && !f.startsWith('archive/'));
const long = files.map((f) => [f, readFileSync(f, 'utf8').split('\n').length] as const).filter(([, n]) => n > MAX);
for (const [f, n] of long) console.error(`${f}: ${n} lines (max ${MAX})`);
process.exitCode = long.length ? 1 : 0;
