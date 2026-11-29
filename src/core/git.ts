import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseDiff, untrackedFile, type DiffFile } from './diff';

function git(cwd: string, args: string[], input?: string): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) =>
      resolve({ ok: !error, out: String(stdout), err: String(stderr) }),
    );
    if (input !== undefined) child.stdin?.end(input);
  });
}

export interface RepoDiff {
  files: DiffFile[];
  note: string | null;
  /** Commits on HEAD that the base doesn't have. 0: the diff is only what isn't committed yet. */
  ahead: number;
}

const MAX_UNTRACKED = 200_000;

/** Branch vs base (WS-2): committed and uncommitted changes, plus untracked files. */
export async function repoDiff(repo: string, base: string): Promise<RepoDiff> {
  const inside = await git(repo, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok) return { files: [], note: 'Not a git repository.', ahead: 0 };
  let note: string | null = null;
  let files: DiffFile[] = [];
  let ahead = 0;
  const hasBase = (await git(repo, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])).ok;
  if (hasBase) {
    const d = await git(repo, ['diff', '--no-color', '--no-ext-diff', '-M', base, '--']);
    files = parseDiff(d.out);
    ahead = await branchAhead(repo, base);
  } else {
    note = `Base "${base}" has no commit yet: showing new files only.`;
  }
  const untracked = await git(repo, ['ls-files', '--others', '--exclude-standard', '-z']);
  for (const rel of untracked.out.split('\0').filter(Boolean)) {
    let content: string | null = null;
    try {
      const buf = await readFile(path.join(repo, rel));
      content = buf.length > MAX_UNTRACKED || buf.includes(0) ? null : buf.toString('utf8');
    } catch {
      content = null;
    }
    files.push(untrackedFile(rel, content));
  }
  return { files, note, ahead };
}

/** Commits on HEAD that the base doesn't have (0 when the base is unknown). */
export async function branchAhead(repo: string, base: string): Promise<number> {
  const n = await git(repo, ['rev-list', '--count', `${base}..HEAD`]);
  return n.ok ? Number(n.out.trim()) || 0 : 0;
}

/** Cockpit's own work item files are never part of a commit it makes. */
const NOT_WORK = ':(exclude).work';

/**
 * What the next commit would contain, as text: the diff against HEAD plus the new files' names.
 * Its hash tells whether a drafted message still matches the changes.
 */
export async function pendingChanges(repo: string): Promise<{ files: string[]; stat: string; diff: string }> {
  const files = (await statusEntries(repo)).map((e) => e.path);
  const [stat, diff] = await Promise.all([
    git(repo, ['diff', '--no-color', '--no-ext-diff', '--stat', 'HEAD', '--', '.', NOT_WORK]),
    git(repo, ['diff', '--no-color', '--no-ext-diff', '-M', 'HEAD', '--', '.', NOT_WORK]),
  ]);
  return { files, stat: stat.out, diff: diff.out };
}

/** Each changed path (not .work/) with its two-letter porcelain status, e.g. "D " or " M". */
async function statusEntries(repo: string): Promise<{ xy: string; path: string }[]> {
  const status = await git(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', NOT_WORK]);
  // -z: "XY path\0", a rename carries its old path as one more \0 field.
  const out: { xy: string; path: string }[] = [];
  const parts = status.out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) continue;
    out.push({ xy: p.slice(0, 2), path: p.slice(3) });
    if (p[0] === 'R' || p[0] === 'C') i++;
  }
  return out;
}

/** Commits everything that isn't committed yet (new files too, .work/ never). */
export async function commitAll(repo: string, message: string): Promise<{ ok: boolean; error?: string; hash?: string }> {
  if (!message.trim()) return { ok: false, error: 'The commit message is empty.' };
  // Exactly the pending files. An exclude pathspec for .work/ makes `git add` fail when .gitignore
  // already ignores it, and the list goes on stdin so its length doesn't matter.
  const entries = await statusEntries(repo);
  if (entries.length === 0) return { ok: false, error: 'Nothing to commit.' };
  // A deletion already staged ("D ", e.g. after `git rm`) is in neither the index nor the working
  // tree, so as a pathspec it matches nothing and git aborts the whole add. It needs no add anyway.
  const toAdd = entries.filter((e) => e.xy !== 'D ').map((e) => e.path);
  if (toAdd.length > 0) {
    const add = await git(repo, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], toAdd.join('\0'));
    if (!add.ok) return { ok: false, error: add.err.trim() || 'git add failed.' };
  }
  const c = await git(repo, ['commit', '-q', '-F', '-', '--cleanup=strip'], message);
  if (!c.ok) return { ok: false, error: (c.err || c.out).trim() || 'git commit failed.' };
  const h = await git(repo, ['rev-parse', '--short', 'HEAD']);
  return { ok: true, hash: h.out.trim() };
}

export async function currentBranch(repo: string): Promise<string | null> {
  const r = await git(repo, ['symbolic-ref', '--short', 'HEAD']);
  return r.ok ? r.out.trim() : null;
}

export async function defaultBase(repo: string): Promise<string> {
  for (const b of ['main', 'master', 'develop']) {
    if ((await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`])).ok) return b;
  }
  return (await currentBranch(repo)) ?? 'main';
}

export async function isGitRepo(repo: string): Promise<boolean> {
  return (await git(repo, ['rev-parse', '--is-inside-work-tree'])).ok;
}

/** All files of the repo (tracked and new, without ignored ones), forward slashes. */
export async function repoFiles(repo: string): Promise<string[]> {
  const r = await git(repo, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  if (r.ok) return [...new Set(r.out.split('\0').filter(Boolean))];
  // Not a git repo: walk it, without the usual heavy folders.
  const out: string[] = [];
  const skip = new Set(['node_modules', '.git', 'dist', 'out', 'bin', 'obj', 'coverage', '.idea', '.vs']);
  async function walk(dir: string, rel: string): Promise<void> {
    if (out.length > 50_000) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r2 = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!skip.has(e.name)) await walk(path.join(dir, e.name), r2);
      } else if (e.isFile()) out.push(r2);
    }
  }
  await walk(repo, '');
  return out;
}

/** The other worktrees of a repo (not the repo itself). [] when there are none or it isn't git. */
export async function worktrees(repo: string): Promise<string[]> {
  const r = await git(repo, ['worktree', 'list', '--porcelain']);
  if (!r.ok) return [];
  const all = r.out
    .split(/\r?\n/)
    .filter((l) => l.startsWith('worktree '))
    .map((l) => path.resolve(l.slice(9).trim()));
  return all.filter((w) => w.toLowerCase() !== path.resolve(repo).toLowerCase());
}

/**
 * A worktree for one work item: on `branch` (made from HEAD when it doesn't exist yet), with
 * `.work` linked to the repo's own so the agent there reads the same spec. The link is excluded
 * from git (`info/exclude`, shared by all worktrees), so no commit can pick it up.
 */
export async function addWorktree(repo: string, folder: string, branch: string): Promise<{ ok: boolean; error?: string }> {
  const exists = (await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).ok;
  const add = await git(repo, exists ? ['worktree', 'add', folder, branch] : ['worktree', 'add', '-b', branch, folder, 'HEAD']);
  if (!add.ok) return { ok: false, error: add.err.trim() || 'git worktree add failed.' };
  const common = (await git(repo, ['rev-parse', '--git-common-dir'])).out.trim();
  if (common) {
    const exclude = path.join(path.resolve(repo, common), 'info', 'exclude');
    const cur = await readFile(exclude, 'utf8').catch(() => '');
    if (!/^\/?\.work\/?\s*$/m.test(cur)) {
      await mkdir(path.dirname(exclude), { recursive: true });
      await writeFile(exclude, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}/.work\n`);
    }
  }
  const link = path.join(folder, '.work');
  if (!existsSync(link)) {
    await mkdir(path.join(repo, '.work'), { recursive: true });
    // A junction needs no admin rights on Windows; elsewhere it is a plain symlink.
    await symlink(path.join(repo, '.work'), link, 'junction').catch(() => undefined);
  }
  return { ok: true };
}

/** IDE-4: a new spec can start in a folder that doesn't exist yet: it becomes an empty repo. */
export async function initRepo(folder: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await mkdir(folder, { recursive: true });
  } catch (e) {
    return { ok: false, error: `Can't create ${folder}: ${(e as Error).message}` };
  }
  if (await isGitRepo(folder)) return { ok: true };
  const r = await git(folder, ['init', '-b', 'main']);
  return r.ok ? { ok: true } : { ok: false, error: r.err.trim() || 'git init failed' };
}
