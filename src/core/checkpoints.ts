import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, rm, rmdir, stat, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * UNDO-1: the working tree as it was before a Claude turn, so the turn can be taken back, whatever
 * changed the files (edits, commands). A snapshot is a git tree, but its objects and its index live
 * in the data folder: the repo, its index, its branches and its history are never written to. Only
 * files git doesn't ignore are in it; ignored ones are never touched. `.work/` has its own history.
 */

export interface FileChange {
  path: string;
  /** What a restore does to it. */
  what: 'revert' | 'delete' | 'bring back';
}

const inWork = (p: string) => /^\.work(\/|$)/i.test(p);

export class Checkpoints {
  private constructor(
    readonly top: string,
    private dir: string,
    private objects: string,
    private index: string,
  ) {}
  private n = 0;

  /** null: not a git working tree, so there is nothing to snapshot with. */
  static async open(cwd: string, dir: string): Promise<Checkpoints | null> {
    const ask = async (...args: string[]) => {
      const r = await run(cwd, args);
      return r.ok ? r.out.replace(/\r?\n$/, '') : null;
    };
    const top = await ask('rev-parse', '--show-toplevel');
    if (!top) return null;
    const objects = await ask('rev-parse', '--git-path', 'objects');
    const index = await ask('rev-parse', '--git-path', 'index');
    if (!objects || !index) return null;
    await mkdir(path.join(dir, 'objects'), { recursive: true });
    return new Checkpoints(path.resolve(top), dir, path.resolve(cwd, objects), path.resolve(cwd, index));
  }

  private git(index: string, args: string[], input?: string, timeout?: number) {
    return run(this.top, args, {
      input,
      timeout,
      env: {
        GIT_INDEX_FILE: index,
        GIT_OBJECT_DIRECTORY: path.join(this.dir, 'objects'),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: this.objects,
        GIT_OPTIONAL_LOCKS: '0',
      },
    });
  }

  private async withIndex<T>(fn: (index: string) => Promise<T>): Promise<T> {
    const index = path.join(this.dir, `index-${process.pid}-${++this.n}`);
    try {
      return await fn(index);
    } finally {
      await rm(index, { force: true }).catch(() => {});
      await rm(`${index}.lock`, { force: true }).catch(() => {});
    }
  }

  /** The tree as it is now. null: it took too long or git couldn't; then this turn has no undo. */
  async take(timeout = 8000): Promise<string | null> {
    return this.withIndex(async (index) => {
      // Starting from the repo's index, git only has to read the files that changed.
      // With its time: git compares it with the files' to know which to read again.
      const s = await stat(this.index).catch(() => null);
      if (s) await copyFile(this.index, index).then(() => utimes(index, s.atime, s.mtime)).catch(() => {});
      const add = await this.git(index, ['add', '-A', '--', '.'], undefined, timeout);
      if (!add.ok) return null;
      const t = await this.git(index, ['write-tree'], undefined, timeout);
      return t.ok ? t.out.trim() : null;
    });
  }

  /** What going from `now` back to `then` does, file by file. */
  async changes(then: string, now: string): Promise<FileChange[] | null> {
    const r = await this.git(this.index, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', then, now]);
    if (!r.ok) return null;
    const f = r.out.split('\0');
    const out: FileChange[] = [];
    for (let i = 0; i + 1 < f.length; i += 2) if (!inWork(f[i + 1])) out.push({ path: f[i + 1], what: f[i] === 'A' ? 'delete' : f[i] === 'D' ? 'bring back' : 'revert' });
    return out;
  }

  /** Puts the files back to `then`. `now` is what the user was shown; if the tree moved on, nothing is done. */
  async restore(then: string, now: string, only?: string[]): Promise<{ ok: boolean; error?: string }> {
    const mine = (c: FileChange) => !only || only.includes(c.path);
    const cur = await this.take();
    if (!cur) return { ok: false, error: 'Could not read the working tree.' };
    const since = (await this.changes(now, cur))?.filter(mine);
    const list = (await this.changes(then, now))?.filter(mine);
    if (!since || !list) return { ok: false, error: 'The snapshot is gone.' };
    if (since.length) return { ok: false, error: 'Files changed in the meantime. Look again.' };
    // Deletes first: a file may stand where a folder has to come back.
    for (const c of list) {
      if (c.what !== 'delete') continue;
      const abs = path.resolve(this.top, c.path);
      const back = path.relative(this.top, abs);
      if (!back || back.startsWith('..') || path.isAbsolute(back)) continue;
      await rm(abs, { force: true });
      for (let d = path.dirname(abs); d !== this.top && d.startsWith(this.top); d = path.dirname(d)) {
        try {
          await rmdir(d);
        } catch {
          break;
        }
      }
    }
    const write = list.filter((c) => c.what !== 'delete').map((c) => c.path);
    if (write.length === 0) return { ok: true };
    return this.withIndex(async (index) => {
      const read = await this.git(index, ['read-tree', then]);
      if (!read.ok) return { ok: false, error: 'The snapshot is gone.' };
      const out = await this.git(index, ['checkout-index', '-f', '-z', '--stdin'], write.join('\0') + '\0');
      return out.ok ? { ok: true } : { ok: false, error: out.err.trim() || 'Some files could not be written.' };
    });
  }
}

/** Snapshots from sessions long closed. */
export async function cleanCheckpoints(root: string, now = Date.now(), days = 7): Promise<void> {
  for (const n of await readdir(root).catch(() => [] as string[])) {
    const d = path.join(root, n);
    const s = await stat(d).catch(() => null);
    if (s?.isDirectory() && now - s.mtimeMs > days * 86_400_000) await rm(d, { recursive: true, force: true }).catch(() => {});
  }
}

function run(cwd: string, args: string[], o: { input?: string; env?: Record<string, string>; timeout?: number } = {}): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    // The user's git hooks (post-index-change) have no business with a snapshot.
    const child = execFile('git', ['-c', `core.hooksPath=${os.devNull}`, '-c', 'core.safecrlf=false', ...args], { cwd, env: { ...process.env, ...o.env }, maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: o.timeout }, (e, out, err) =>
      resolve({ ok: !e, out: String(out), err: String(err) }),
    );
    child.stdin?.on('error', () => {});
    if (o.input !== undefined) child.stdin?.end(o.input);
  });
}
