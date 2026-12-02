import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Checkpoints } from './checkpoints';

const tmp = (n: string) => mkdtempSync(path.join(tmpdir(), `cockpit-cp-${n}-`));
function repo(crlf = false) {
  const r = tmp('repo');
  const git = (...a: string[]) => execFileSync('git', a, { cwd: r, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['core.autocrlf', String(crlf)]]) git('config', k, v);
  mkdirSync(path.join(r, 'src'));
  writeFileSync(path.join(r, 'src', 'a.ts'), 'a1\n');
  writeFileSync(path.join(r, 'b.ts'), 'b1\n');
  writeFileSync(path.join(r, '.gitignore'), 'ignored.txt\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  const p = (...x: string[]) => path.join(r, ...x);
  return { r, git, p, read: (...x: string[]) => readFileSync(p(...x), 'utf8') };
}
const objects = (r: string) => readdirSync(path.join(r, '.git', 'objects'), { recursive: true }).length;

describe('checkpoints', () => {
  it('puts changed, new and deleted files back, and the undo itself can be taken back', async () => {
    const { r, git, p, read } = repo();
    // My own uncommitted and staged work is part of "before".
    writeFileSync(p('b.ts'), 'mine\n');
    git('add', 'b.ts');
    writeFileSync(p('draft üö.txt'), 'untracked\n');
    writeFileSync(p('ignored.txt'), 'x');
    const before = { objects: objects(r), index: readFileSync(p('.git', 'index')).toString('hex'), refs: git('for-each-ref') };
    const c = (await Checkpoints.open(r, tmp('data')))!;
    const t1 = (await c.take())!;
    writeFileSync(p('b.ts'), 'claude\n');
    rmSync(p('draft üö.txt'));
    rmSync(p('src'), { recursive: true });
    mkdirSync(p('new', 'deep'), { recursive: true });
    writeFileSync(p('new', 'deep', 'n.ts'), 'n');
    writeFileSync(p('ignored.txt'), 'y');
    const now = (await c.take())!;
    expect((await c.changes(t1, now))!.map((x) => `${x.what} ${x.path}`).sort()).toEqual(['bring back draft üö.txt', 'bring back src/a.ts', 'delete new/deep/n.ts', 'revert b.ts']);
    expect(await c.restore(t1, now)).toEqual({ ok: true });
    expect([read('b.ts'), read('draft üö.txt'), read('src', 'a.ts'), existsSync(p('new')), read('ignored.txt')]).toEqual(['mine\n', 'untracked\n', 'a1\n', false, 'y']);
    // The repo itself was never written to.
    expect({ objects: objects(r), index: readFileSync(p('.git', 'index')).toString('hex'), refs: git('for-each-ref') }).toEqual(before);
    expect(await c.restore(now, (await c.take())!)).toEqual({ ok: true });
    expect([read('b.ts'), existsSync(p('src')), read('new', 'deep', 'n.ts')]).toEqual(['claude\n', false, 'n']);
  }, 30_000);

  it('does nothing when a file changed after I was shown the list', async () => {
    const { r, p, read } = repo();
    const c = (await Checkpoints.open(r, tmp('data')))!;
    const t = (await c.take())!;
    writeFileSync(p('b.ts'), '2');
    const now = (await c.take())!;
    writeFileSync(p('src', 'a.ts'), 'edited by me');
    expect((await c.restore(t, now)).ok).toBe(false);
    expect([read('b.ts'), read('src', 'a.ts')]).toEqual(['2', 'edited by me']);
  }, 30_000);

  it('works in a subfolder, a worktree, a repo without commits, with CRLF files and commits in between; .work stays', async () => {
    const { r, git, p, read } = repo(true);
    writeFileSync(p('b.ts'), 'one\r\ntwo\r\n');
    mkdirSync(p('.work', 'K-1'), { recursive: true });
    writeFileSync(p('.work', 'K-1', 'spec.md'), 'v1');
    const c = (await Checkpoints.open(p('src'), tmp('data')))!;
    const t = (await c.take())!;
    writeFileSync(p('b.ts'), 'x\r\n');
    writeFileSync(p('.work', 'K-1', 'spec.md'), 'v2');
    git('commit', '-qam', 'by claude');
    const now = (await c.take())!;
    expect((await c.changes(t, now))!.map((x) => x.path)).toEqual(['b.ts']);
    expect((await c.restore(t, now)).ok).toBe(true);
    expect([read('b.ts'), read('.work', 'K-1', 'spec.md')]).toEqual(['one\r\ntwo\r\n', 'v2']);

    const wt = path.join(tmp('wt'), 'w');
    git('worktree', 'add', '-q', '-b', 'w', wt);
    const c2 = (await Checkpoints.open(wt, tmp('data')))!;
    const t2 = (await c2.take())!;
    writeFileSync(path.join(wt, 'b.ts'), 'changed');
    expect((await c2.restore(t2, (await c2.take())!)).ok).toBe(true);
    expect(readFileSync(path.join(wt, 'b.ts'), 'utf8')).toBe('x\r\n');

    const empty = tmp('empty');
    execFileSync('git', ['init', '-q'], { cwd: empty });
    const c3 = (await Checkpoints.open(empty, tmp('data')))!;
    const t3 = (await c3.take())!;
    writeFileSync(path.join(empty, 'f'), '1');
    expect((await c3.restore(t3, (await c3.take())!)).ok).toBe(true);
    expect(existsSync(path.join(empty, 'f'))).toBe(false);
    expect(await Checkpoints.open(tmp('plain'), tmp('data'))).toBeNull();
  }, 60_000);
});
