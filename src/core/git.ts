import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseDiff, untrackedFile, type DiffFile } from './diff';
import { addedLines, type ScanFile } from './secrets';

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
  /** Commits on HEAD since it left the base. 0: the diff is only what isn't committed yet. */
  ahead: number;
  /** The ref the fork point came from, e.g. origin/release/2.4 when the local branch is stale. */
  from?: string;
}

const MAX_UNTRACKED = 200_000;

/** Branches a feature branch is cut from: release lines and the main lines. Others' feature branches never count. */
const BASE_LIKE = /^(?:release|releases|hotfix|support)[/-].+|^(?:main|master|develop|development|trunk)$/i;
/** Newest release lines first; older ones can't be where a current branch started. */
const MAX_DETECTED = 30;

/**
 * Where the branch left its base, worked out fresh each time; task.md's base is only a hint.
 * Candidates: that base with each remote's copy of it, and every release or main line on disk
 * (local and remote, newest first). The newest fork point among them wins, so a stale local
 * branch or a wrong base in task.md doesn't matter. Diffing against that point shows the branch's
 * own changes only: not other tickets merged in from the base, and not the base's newer commits
 * as if the branch had reverted them. Only refs already on disk: nothing is fetched.
 */
export async function forkPoint(repo: string, base: string): Promise<{ commit: string; from: string } | null> {
  const hinted = [base];
  if (!base.includes('/') || (await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${base}`])).ok) {
    const remotes = await git(repo, ['for-each-ref', '--format=%(refname:short)', `refs/remotes/*/${base}`]);
    hinted.push(...remotes.out.split(/\r?\n/).map((r) => r.trim()).filter((r) => r && r !== base));
  }
  const current = await currentBranch(repo);
  const all = await git(repo, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)', 'refs/heads', 'refs/remotes']);
  const detected: string[] = [];
  for (const full of all.out.split(/\r?\n/).map((r) => r.trim()).filter(Boolean)) {
    const local = full.startsWith('refs/heads/');
    const short = local ? full.slice(11) : full.slice(13);
    const name = local ? short : short.slice(short.indexOf('/') + 1);
    if (!BASE_LIKE.test(name) || (local && name === current) || hinted.includes(short)) continue;
    detected.push(short);
    if (detected.length >= MAX_DETECTED) break;
  }
  const found: { commit: string; from: string; hint: boolean }[] = [];
  for (const from of [...hinted, ...detected]) {
    const mb = await git(repo, ['merge-base', 'HEAD', `${from}^{commit}`]);
    const commit = mb.out.trim();
    if (mb.ok && commit) found.push({ commit, from, hint: hinted.includes(from) });
  }
  // The newest fork point: every other one is its ancestor.
  let newest: string | null = null;
  for (const f of found) {
    if (!newest || (f.commit !== newest && (await git(repo, ['merge-base', '--is-ancestor', newest, f.commit])).ok)) newest = f.commit;
  }
  if (!newest) return null;
  const tied = found.filter((f) => f.commit === newest);
  // Several lines share it (12.2 and 12.3 cut after it): task.md's if it is one, else the closest.
  const hint = tied.find((f) => f.hint);
  if (hint || tied.length === 1) return { commit: newest, from: (hint ?? tied[0]).from };
  let best = tied[0];
  let least = Infinity;
  for (const f of tied) {
    const n = Number((await git(repo, ['rev-list', '--count', `${newest}..${f.from}`])).out.trim());
    if (n < least) (least = n), (best = f);
  }
  return { commit: newest, from: best.from };
}

/** Branch vs base (WS-2): what the branch changed since it left the base, committed or not, plus untracked files. */
export async function repoDiff(repo: string, base: string): Promise<RepoDiff> {
  const inside = await git(repo, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok) return { files: [], note: 'Not a git repository.', ahead: 0 };
  let note: string | null = null;
  let files: DiffFile[] = [];
  let ahead = 0;
  let from: string | undefined;
  // HEAD: only what isn't committed yet (the next commit).
  const hasHead = base === 'HEAD' && (await git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).ok;
  const fork = base === 'HEAD' ? (hasHead ? { commit: 'HEAD', from: 'HEAD' } : null) : await forkPoint(repo, base);
  if (fork) {
    const d = await git(repo, ['diff', '--no-color', '--no-ext-diff', '-M', fork.commit, '--']);
    files = parseDiff(d.out);
    ahead = await commitsSince(repo, fork.commit);
    from = fork.from;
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
  return { files, note, ahead, from };
}

async function commitsSince(repo: string, commit: string): Promise<number> {
  const n = await git(repo, ['rev-list', '--count', `${commit}..HEAD`]);
  return n.ok ? Number(n.out.trim()) || 0 : 0;
}

/** Commits on HEAD since it left the base (0 when the base is unknown). */
export async function branchAhead(repo: string, base: string): Promise<number> {
  const fork = await forkPoint(repo, base);
  return fork ? commitsSince(repo, fork.commit) : 0;
}

/** Cockpit's own work item files are never part of a commit it makes. */
const NOT_WORK = ':(exclude).work';

/**
 * What the next commit would contain, as text: the diff against HEAD plus the new files' names.
 * Its hash tells whether a drafted message still matches the changes.
 */
/** Files I left out of the commit, as pathspecs. */
const without = (excluded: string[]) => excluded.map((p) => `:(top,exclude,literal)${p}`);

export async function pendingChanges(repo: string, excluded: string[] = []): Promise<{ files: string[]; stat: string; diff: string; scan: ScanFile[] }> {
  const entries = await statusEntries(repo, excluded);
  const [stat, diff] = await Promise.all([
    git(repo, ['diff', '--no-color', '--no-ext-diff', '--stat', 'HEAD', '--', '.', NOT_WORK, ...without(excluded)]),
    git(repo, [...SCAN_DIFF, 'HEAD', '--', '.', NOT_WORK, ...without(excluded)]),
  ]);
  // The text that is scanned is the text that is sent: a change in between can't slip through.
  return { files: entries.map((e) => e.path), stat: stat.out, diff: diff.out, scan: await scanOf(repo, entries, diff.ok ? diff.out : null) };
}

/** A diff in git's own form whatever the user's config says (prefixes, textconv): the secret scan reads it. */
const SCAN_DIFF = ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', '-M'];
const MAX_SCAN = 5_000_000;

/** A file's text for the scan: the first 5 MB, UTF-16 too (PowerShell writes it). null: binary, a link or gone. */
async function textOf(file: string): Promise<string | null> {
  try {
    const st = await lstat(file);
    if (!st.isFile()) return null;
    const f = await open(file);
    try {
      const size = Math.min(st.size, MAX_SCAN);
      const { buffer, bytesRead } = await f.read(Buffer.alloc(size), 0, size, 0);
      const buf = buffer.subarray(0, bytesRead);
      if (buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le');
      if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(0, buf.length & ~1)).swap16().toString('utf16le');
      return buf.includes(0) ? null : buf.toString('utf8');
    } finally {
      await f.close();
    }
  } catch {
    return null;
  }
}

/** What each entry adds, for the secret scan. Not in the diff (new, binary to git, no diff at all): the whole file. */
async function scanOf(repo: string, entries: { xy: string; path: string }[], diff: string | null): Promise<ScanFile[]> {
  const d = addedLines(diff ?? '');
  const out: ScanFile[] = [];
  for (const e of entries) {
    const lines = e.xy === '??' || d.binary.has(e.path) ? undefined : d.lines.get(e.path);
    const text = lines ? null : await textOf(path.join(repo, e.path));
    const deleted = /^.?D.?$/.test(e.xy) && !lines?.length && text === null;
    out.push({ path: e.path, deleted, lines: lines ?? (text ?? '').split('\n').map((t, i) => ({ no: i + 1, text: t.replace(/\r$/, '') })) });
  }
  return out;
}

/** Each changed path (not .work/) with its two-letter porcelain status, e.g. "D " or " M". */
async function statusEntries(repo: string, excluded: string[] = []): Promise<{ xy: string; path: string; old?: string }[]> {
  const left = new Set(excluded);
  const status = await git(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', NOT_WORK]);
  // -z: "XY path\0", a rename carries its old path as one more \0 field.
  const out: { xy: string; path: string; old?: string }[] = [];
  const parts = status.out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) continue;
    const e = { xy: p.slice(0, 2), path: p.slice(3), old: p[0] === 'R' ? parts[i + 1] : undefined };
    if (p[0] === 'R' || p[0] === 'C') i++;
    if (!left.has(e.path)) out.push(e);
  }
  return out;
}

/**
 * Commits everything that isn't committed yet (new files too, .work/ never). `refuse` sees what is
 * about to be committed twice: before anything is staged, and as staged, in case a file changed in between.
 */
export async function commitAll(repo: string, message: string, refuse?: (scan: ScanFile[], staged: boolean) => string | null, excluded: string[] = []): Promise<{ ok: boolean; error?: string; hash?: string }> {
  if (!message.trim()) return { ok: false, error: 'The commit message is empty.' };
  // Exactly the pending files. An exclude pathspec for .work/ makes `git add` fail when .gitignore
  // already ignores it, and the list goes on stdin so its length doesn't matter.
  const entries = await statusEntries(repo, excluded);
  if (entries.length === 0) return { ok: false, error: 'Nothing to commit.' };
  const no = refuse?.((await pendingChanges(repo, excluded)).scan, false);
  if (no) return { ok: false, error: no };
  // A deletion already staged ("D ", e.g. after `git rm`) is in neither the index nor the working
  // tree, so as a pathspec it matches nothing and git aborts the whole add. It needs no add anyway.
  const toAdd = entries.filter((e) => e.xy !== 'D ').map((e) => e.path);
  if (toAdd.length > 0) {
    const add = await git(repo, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], toAdd.join('\0'));
    if (!add.ok) return { ok: false, error: add.err.trim() || 'git add failed.' };
  }
  if (refuse) {
    const d = await git(repo, [...SCAN_DIFF, '--cached', 'HEAD', '--', '.', ...without(excluded)]);
    const late = refuse(await scanOf(repo, (await statusEntries(repo, excluded)).filter((e) => !/[ ?]/.test(e.xy[0])), d.ok ? d.out : null), true);
    if (late) return { ok: false, error: late };
  }
  // Some files left out: --only takes the rest and nothing else, also when others are staged.
  const c = excluded.length
    ? await git(repo, ['commit', '-q', '--only', '-m', message, '--cleanup=strip', '--pathspec-from-file=-', '--pathspec-file-nul'], entries.flatMap((e) => (e.old ? [e.path, e.old] : [e.path])).map((p) => `:(top,literal)${p}`).join('\0'))
    : await git(repo, ['commit', '-q', '-F', '-', '--cleanup=strip'], message);
  if (!c.ok) return { ok: false, error: (c.err || c.out).trim() || 'git commit failed.' };
  const h = await git(repo, ['rev-parse', '--short', 'HEAD']);
  return { ok: true, hash: h.out.trim() };
}

/** Puts pending files back to HEAD: changes undone, new files deleted. The caller keeps a copy first. */
export async function discardFiles(repo: string, paths: string[]): Promise<{ ok: boolean; error?: string; paths: string[] }> {
  const want = new Set(paths);
  const entries = (await statusEntries(repo)).filter((e) => want.has(e.path));
  const all = [...new Set(entries.flatMap((e) => (e.old ? [e.path, e.old] : [e.path])))];
  if (all.length === 0) return { ok: false, error: 'Nothing to discard there.', paths: [] };
  const spec = (p: string) => `:(top,literal)${p}`;
  const top = (await git(repo, ['rev-parse', '--show-toplevel'])).out.trim();
  for (const p of all) {
    const inHead = (await git(repo, ['cat-file', '-e', `HEAD:${p}`])).ok;
    if (inHead) {
      const r = await git(repo, ['restore', '--source=HEAD', '--staged', '--worktree', '--', spec(p)]);
      if (!r.ok) return { ok: false, error: r.err.trim() || `Could not put ${p} back.`, paths: all };
    } else {
      await git(repo, ['rm', '-q', '--cached', '-f', '--ignore-unmatch', '--', spec(p)]);
      await rm(path.join(top, p), { force: true });
    }
  }
  return { ok: true, paths: all };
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
  const self = canonical(repo);
  return all.filter((w) => canonical(w) !== self);
}

/** One spelling per folder: git prints long names, a TEMP path may come as an 8.3 name (RUNNER~1). */
function canonical(p: string): string {
  let out = path.resolve(p);
  try {
    out = realpathSync.native(out);
  } catch {
    // gone or unreadable: compare as given
  }
  return out.toLowerCase();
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
