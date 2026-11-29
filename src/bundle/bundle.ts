import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** `npm run bundle` (PACK-1..3): the onboarding zip for a second machine. */
export interface BundleResult {
  code: number;
  out: string;
  zip: string | null;
}

function git(cwd: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) =>
    execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) =>
      resolve({ ok: !error, out: String(stdout), err: String(stderr) }),
    ),
  );
}

const fail = (out: string): BundleResult => ({ code: 1, out, zip: null });

/** Files `git status` shows as changed or untracked (ignored files don't count). */
export async function dirtyFiles(repo: string): Promise<string[]> {
  const s = await git(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const parts = s.out.split('\0').filter(Boolean);
  const files: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    files.push(parts[i].slice(3));
    if (/^[RC]/.test(parts[i])) i++; // a rename carries its old name as the next entry
  }
  return files;
}

export async function makeBundle(repo: string): Promise<BundleResult> {
  const top = await git(repo, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return fail('Not a git repository.');
  const root = path.resolve(top.out.trim());

  const dirty = await dirtyFiles(root);
  if (dirty.length > 0) {
    return fail(`The working tree has uncommitted changes; commit or stash them first:\n${dirty.map((f) => `  ${f}`).join('\n')}`);
  }

  let version: string;
  try {
    version = String(JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version ?? '');
  } catch {
    return fail('No readable package.json in the repo root.');
  }
  if (!version) return fail('package.json has no version.');
  const sha = (await git(root, ['rev-parse', '--short', 'HEAD'])).out.trim();
  const name = `cockpit-${version}-${sha}.zip`;
  const zip = path.join(root, name);

  const stage = await mkdtemp(path.join(tmpdir(), 'cockpit-bundle-'));
  try {
    const setup = path.join(stage, 'SETUP.md');
    await writeFile(setup, setupGuide(version));
    // D2: built from HEAD, so untracked and ignored files never get in; --add-file puts extras at the root.
    const a = await git(root, ['archive', '--format=zip', `--output=${zip}`, `--add-file=${setup}`, 'HEAD']);
    if (!a.ok) {
      await rm(zip, { force: true });
      return fail(`git archive failed: ${a.err.trim()}`);
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  return { code: 0, out: `Wrote ${name}`, zip };
}

/** The setup guide that travels in the zip (SETUP-1). */
export function setupGuide(version: string): string {
  return `# Setting up Marrow (Cockpit ${version}) on this PC

This zip is the full source code: change anything you like, then run it again with \`npm start\`.

## You need

- **Node.js 22 or newer** (https://nodejs.org). Check with \`node -v\`.
- **Git** (https://git-scm.com). Check with \`git --version\`.
- **Claude Code**, installed and logged in. Check with \`claude --version\`.

## Start it

1. Unzip to a folder of your choice, for example \`C:\\Projekte\\cockpit\`.
2. Open a terminal in that folder and run:

   \`\`\`
   npm install
   npm start
   \`\`\`

   \`npm start\` builds the app and opens Marrow. Later starts only need \`npm start\`.
3. Optional: to connect Claude Code to Marrow, open Claude Code in this folder and say
   *"follow ONBOARDING.md"*. It adds one line to \`~/.claude/CLAUDE.md\` and the \`/spec\` skill.

## Good to know

- Closing the window hides Marrow in the tray. To really quit, right-click the tray icon and choose Quit.
  Only one Marrow runs at a time. If an old one is still in the tray, a new start brings that one back.
- Marrow keeps its data in \`%APPDATA%\\cockpit\`, outside this folder.
- Nothing leaves the PC except Claude's own model calls (PRIV-1).
- Checks while you tinker: \`npm run typecheck\`, \`npm test\`, \`npm run test:all\` (includes the UI tests).
- The zip has no git history. To track your changes, run \`git init\` here, or clone the private
  repository instead of using the zip if you have access to it.
`;
}
