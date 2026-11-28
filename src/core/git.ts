import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseDiff, untrackedFile, type DiffFile } from './diff';

function git(cwd: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) =>
      resolve({ ok: !error, out: String(stdout), err: String(stderr) }),
    );
  });
}

export interface RepoDiff {
  files: DiffFile[];
  note: string | null;
}

const MAX_UNTRACKED = 200_000;

/** Branch vs base (WS-2): committed and uncommitted changes, plus untracked files. */
export async function repoDiff(repo: string, base: string): Promise<RepoDiff> {
  const inside = await git(repo, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok) return { files: [], note: 'Not a git repository.' };
  let note: string | null = null;
  let files: DiffFile[] = [];
  const hasBase = (await git(repo, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])).ok;
  if (hasBase) {
    const d = await git(repo, ['diff', '--no-color', '--no-ext-diff', '-M', base, '--']);
    files = parseDiff(d.out);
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
  return { files, note };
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
