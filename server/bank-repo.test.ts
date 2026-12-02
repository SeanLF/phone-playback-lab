// The bank as committed: every round in results/ reads back through the meta.json schema, ran after the
// private file's time, played only media/manifest.json files and names nothing private (gitleaks can't
// see inside events.jsonl.gz); every round results/FINDINGS.md names is there.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { mediaOf, PRIVATE_FILE_UNTIL, privateIn, readBank } from './bank.ts';
import { findings } from './bank-pages.ts';

const at = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const bank = readBank(at('results'));
const listed = new Set(
  (JSON.parse(readFileSync(at('media/manifest.json'), 'utf8')) as { files: { file: string }[] }).files.map(
    (f) => f.file,
  ),
);

describe('results/', () => {
  it.each(bank.map((r) => [r.id, r] as const))('%s: public media only, nothing private', (id, r) => {
    expect(id.startsWith(`${r.meta.started.slice(0, 10)}-${r.meta.round}`)).toBe(true);
    expect(r.meta.started >= PRIVATE_FILE_UNTIL, 'measured on the earlier private file').toBe(true);
    for (const file of mediaOf(r.events)) expect(listed).toContain(file);
    expect(privateIn(r.events.map((e) => JSON.stringify(e)).join('\n'))).toBeNull();
  });

  it('holds every round results/FINDINGS.md names', () => {
    const ids = new Set(bank.map((r) => r.id));
    for (const f of findings(readFileSync(at('results/FINDINGS.md'), 'utf8')))
      for (const id of f.rounds) expect(ids, `${f.text}`).toContain(id);
  });
});
