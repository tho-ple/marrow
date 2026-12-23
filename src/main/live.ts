import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { changeLine, firstProblem, stale, swapKind, testArgs, type MarrowState, type Prints } from '../core/live';
import { watchTree } from '../core/watch';
import type { MarrowChange, MarrowView } from '../shared/api';

/** Set by src/boot/boot.cjs when this app is a marrow; `npm start` in the repo is none (D1). */
export interface Boot {
  home: string;
  version: string;
  asBorn: boolean;
}
export const boot = (globalThis as { __marrow?: Boot }).__marrow ?? null;

interface Ran {
  ok: boolean;
  out: string;
}

/**
 * COCKPIT-12: watches a marrow's own source. A change is built and tested beside the running
 * version; one that passes goes into the window, or waits for my click when it needs a restart.
 */
export class Live {
  readonly source: string;
  readonly versions: string;
  private stateFile: string;
  /** The version the window shows; main runs `boot.version`, whose core files are the same. */
  private shown: string;
  /** Passed, and waiting for the restart. */
  private next: string | null = null;
  private status: MarrowView['status'] = 'idle';
  private note: string | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private stop: (() => void) | null = null;

  constructor(
    private boot: Boot,
    private o: {
      changed: (v: MarrowView) => void;
      /** Puts a version's window in place; false: it didn't come up and the old one is back. */
      swap: (rendererDir: string, backTo: string) => Promise<boolean>;
    },
  ) {
    this.source = path.join(boot.home, 'source');
    this.versions = path.join(boot.home, 'versions');
    this.stateFile = path.join(boot.home, 'state.json');
    this.shown = boot.version;
  }

  rendererDir(id = this.shown): string {
    return path.join(this.versions, id, 'renderer');
  }

  // ---------- state ----------

  private state(): MarrowState {
    try {
      return JSON.parse(readFileSync(this.stateFile, 'utf8')) as MarrowState;
    } catch {
      return { current: this.boot.version, good: this.boot.version };
    }
  }

  private save(change: Partial<MarrowState>): void {
    const s = { ...this.state(), ...change };
    writeFileSync(`${this.stateFile}.tmp`, JSON.stringify(s, null, 2));
    renameSync(`${this.stateFile}.tmp`, this.stateFile);
  }

  private say(status: MarrowView['status'], note: string | null = null): void {
    this.status = status;
    this.note = note;
    void this.view().then(this.o.changed);
  }

  async view(): Promise<MarrowView> {
    const me = await readFile(path.join(this.boot.home, 'marrow.json'), 'utf8').then((t) => JSON.parse(t) as { name?: string; born?: string }, () => ({}) as { name?: string; born?: string });
    return { name: me.name ?? 'Marrow', born: me.born ?? '', asBorn: this.boot.asBorn, source: this.source, status: this.status, note: this.note };
  }

  // ---------- start ----------

  /** The first window is up: this version works. Then the source is watched. */
  async started(): Promise<void> {
    if (this.boot.asBorn) return;
    const left = this.state().fellBack;
    this.save({ current: this.boot.version, good: this.boot.version, starting: null, fellBack: null });
    if (left) this.say('failed', 'The last change kept Marrow from starting, so it went back to the version before.');
    if (!existsSync(this.source)) return;
    this.stop = watchTree(this.source, () => this.check(), 700);
    this.check();
  }

  close(): void {
    this.stop?.();
    this.stop = null;
  }

  // ---------- a change ----------

  check(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.once()
      .catch((e: unknown) => this.say('failed', (e as Error).message))
      .finally(() => {
        this.running = null;
        if (this.again && this.stop) {
          this.again = false;
          this.check();
        }
      });
  }

  private async once(): Promise<void> {
    const id = await this.fingerprint();
    if (id === this.next) return;
    if (id === this.shown || (await this.sameAsBorn(id))) {
      this.next = null;
      this.save({ current: this.shown });
      await this.keep(id);
      this.say('idle');
      return;
    }
    // Falling back left the source as it was; it isn't tried again until it changes.
    if (this.state().failed?.includes(id)) return this.say('failed', this.note ?? 'The last change did not start, so Marrow runs the version before.');

    this.say('checking');
    const dir = path.join(this.versions, id);
    const building = `${dir}.new`;
    await rm(building, { recursive: true, force: true });
    const results = await Promise.all([
      existsSync(path.join(dir, 'main.js')) ? { ok: true, out: '' } : this.node(['build.mjs', '--out', building]),
      this.node([path.join('node_modules', 'typescript', 'bin', 'tsc'), '--noEmit']),
      this.node([path.join('node_modules', 'vitest', 'vitest.mjs'), ...testArgs(await this.changedSince(id))]),
    ]);
    // Edited meanwhile: what was tested isn't what is there now.
    if ((await this.fingerprint()) !== id) {
      this.again = true;
      return;
    }
    const bad = results.find((r) => !r.ok);
    if (bad) {
      await rm(building, { recursive: true, force: true });
      return this.say('failed', firstProblem(bad.out));
    }
    if (existsSync(building)) await rename(building, dir);

    const kind = swapKind(await prints(path.join(this.versions, this.boot.version)), await prints(dir));
    if (kind === 'restart') {
      this.next = id;
      return this.say('restart');
    }
    this.next = null;
    if (swapKind(await prints(path.join(this.versions, this.shown)), await prints(dir)) !== 'none') {
      if (!(await this.o.swap(this.rendererDir(id), this.rendererDir()))) {
        this.save({ failed: [...(this.state().failed ?? []), id].slice(-50) });
        return this.say('failed', 'The last change kept the window from loading, so the version before is back.');
      }
    }
    this.shown = id;
    this.save({ current: id, good: id });
    await this.keep(id);
    this.say('changed');
    void this.prune();
  }

  /** Restarts into the version that waits. The caller ends the app. */
  takeNext(): boolean {
    if (!this.next) return false;
    this.save({ current: this.next, starting: null });
    return true;
  }

  // ---------- history ----------

  /** What runs is what the source holds: it goes into the marrow's own history (D2). */
  private async keep(id: string): Promise<void> {
    const dirty = (await this.git(['status', '--porcelain', '-z', '--no-renames'])).out.split('\0').filter(Boolean).map((l) => l.slice(3));
    if (!dirty.length || (await this.fingerprint()) !== id) return;
    await this.git(['add', '-A']);
    await this.git(['commit', '-q', '-m', changeLine(dirty)]);
  }

  async changes(): Promise<MarrowChange[]> {
    const r = await this.git(['log', '--format=%H%x00%cI%x00%s', '-n', '500']);
    const rows = r.out.split('\n').filter(Boolean).map((l) => l.split('\0'));
    // The oldest one is the birth.
    return rows.slice(0, -1).map(([hash, at, text]) => ({ hash, at, text }));
  }

  async diff(hash: string): Promise<string> {
    if (!/^[0-9a-f]{40}$/.test(hash)) return '';
    return (await this.git(['show', '--format=', '--stat', '--patch', hash])).out.slice(0, 200_000);
  }

  /** HIST-3: takes one change back as a new one; the watcher then builds and shows it. */
  async undo(hash: string): Promise<{ ok: boolean; error?: string }> {
    const list = await this.changes();
    const c = list.find((x) => x.hash === hash);
    if (!c) return { ok: false, error: 'This change is not in the history.' };
    if ((await this.git(['status', '--porcelain'])).out.trim()) return { ok: false, error: 'The source has a change that is not in yet. Finish or drop that one first.' };
    const r = await this.git(['revert', '--no-commit', hash]);
    if (r.ok) {
      const done = await this.git(['commit', '-q', '-m', `Undo: ${c.text}`]);
      if (done.ok) return { ok: true };
    }
    // HIST-4: later changes touch the same lines. Nothing is changed.
    const files = (await this.git(['show', '--format=', '--name-only', hash])).out.split('\n').filter(Boolean);
    await this.git(['revert', '--abort']);
    const later = (await this.git(['log', '--format=%s', `${hash}..HEAD`, '--', ...files])).out.split('\n').filter(Boolean);
    return { ok: false, error: `Later changes build on this one. Undo first: ${later.slice(0, 3).join('; ') || 'the changes after it'}.` };
  }

  // ---------- helpers ----------

  /** The id of the source as it is now: git's own tree hash, worked out in an index of its own. */
  private async fingerprint(): Promise<string> {
    const env = { GIT_INDEX_FILE: path.join(this.boot.home, 'live.index') };
    await this.must(['read-tree', 'HEAD'], env);
    await this.must(['add', '-A'], env);
    return (await this.must(['write-tree'], env)).trim();
  }

  private async bornTree(): Promise<string> {
    const first = (await this.must(['rev-list', '--max-parents=0', 'HEAD'])).trim();
    return (await this.must(['rev-parse', `${first}^{tree}`])).trim();
  }

  private async sameAsBorn(id: string): Promise<boolean> {
    return this.shown === 'born' && (await this.bornTree()) === id;
  }

  /** Files that differ from the version that runs. Deleted ones too: what imported them is changed as well. */
  private async changedSince(id: string): Promise<string[]> {
    const from = this.boot.version === 'born' ? await this.bornTree() : this.boot.version;
    // Git drops trees nobody points to after a while; then everything counts as changed.
    const r = await this.git(['diff-tree', '-r', '--name-only', '--no-renames', from, id]);
    return r.ok ? r.out.split('\n').filter(Boolean) : ['package.json'];
  }

  private async must(args: string[], env?: Record<string, string>): Promise<string> {
    const r = await this.git(args, env);
    if (!r.ok) throw new Error(`git ${args[0]} failed in ${this.source}: ${firstProblem(r.out)}`);
    return r.out;
  }

  private git(args: string[], env: Record<string, string> = {}): Promise<Ran> {
    return run('git', args, this.source, env);
  }

  /** Runs on the Node inside Electron (D3), behind whatever I am doing. */
  private node(args: string[]): Promise<Ran> {
    return run(process.execPath, args, this.source, { ELECTRON_RUN_AS_NODE: '1', MARROW_CHECK: '1' }, true);
  }

  private async prune(): Promise<void> {
    const names = await readdir(this.versions).catch(() => [] as string[]);
    const dated = await Promise.all(names.map(async (n) => ({ n, at: (await stat(path.join(this.versions, n)).catch(() => null))?.mtimeMs ?? 0 })));
    const s = this.state();
    const ids = dated.sort((a, b) => b.at - a.at).map((x) => x.n);
    for (const id of stale(ids, [s.current, s.good, this.shown, this.next, this.boot.version])) {
      // Only what this class builds: folders named by a tree hash.
      if (/^[0-9a-f]{40}(\.new)?$/.test(id)) await rm(path.join(this.versions, id), { recursive: true, force: true }).catch(() => {});
    }
  }
}

function run(file: string, args: string[], cwd: string, env: Record<string, string>, quiet = false): Promise<Ran> {
  const clean: Record<string, string | undefined> = { ...process.env };
  // This app's own switches must not reach its tests.
  for (const k of Object.keys(clean)) if (/^COCKPIT_/.test(k)) delete clean[k];
  return new Promise((resolve) => {
    const child = execFile(file, args, { cwd, env: { ...clean, ...env }, windowsHide: true, timeout: 5 * 60_000, maxBuffer: 32 * 1024 * 1024 }, (err, out, errOut) =>
      resolve({ ok: !err, out: err ? `${out}\n${errOut}` || err.message : String(out) }),
    );
    if (quiet && child.pid) {
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        /* runs at normal priority */
      }
    }
  });
}

async function prints(dir: string): Promise<Prints> {
  const out: Prints = {};
  const names = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  await Promise.all(
    names
      .filter((e) => e.isFile())
      .map(async (e) => {
        const abs = path.join(e.parentPath, e.name);
        out[path.relative(dir, abs).split(path.sep).join('/')] = createHash('sha1').update(await readFile(abs)).digest('hex');
      }),
  );
  return out;
}
