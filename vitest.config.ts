// Tests import the playsvideo sources the Service Worker bundles under the same alias (rolldown.config.ts).
// Agent worktrees live under .claude/worktrees/ and carry their own copies of the tests.
import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@psv': fileURLToPath(new URL('../playsvideo/.variants/wt-br/src', import.meta.url)) } },
  test: { exclude: [...configDefaults.exclude, '.claude/**'] },
});
