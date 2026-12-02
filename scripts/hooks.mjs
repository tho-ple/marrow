import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * `npm ci` / `npm install` (prepare): points this clone's git hooks at .githooks/, so the full
 * test suite runs before a push. Not in CI, not outside a git clone, and never over a hooks path
 * someone set on purpose.
 */
const root = path.resolve(import.meta.dirname, '..');
if (process.env.CI || !existsSync(path.join(root, '.git'))) process.exit(0);
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
let current = '';
try {
  current = git('config', '--local', '--get', 'core.hooksPath');
} catch {
  // not set
}
if (current && current !== '.githooks') {
  console.log(`hooks: core.hooksPath is ${current}; leaving it. To use Marrow's: git config core.hooksPath .githooks`);
} else if (!current) {
  git('config', '--local', 'core.hooksPath', '.githooks');
  console.log('hooks: the full test suite now runs before each push (git push --no-verify skips it once).');
}
