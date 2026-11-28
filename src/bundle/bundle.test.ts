import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { beforeAll, describe, expect, it } from 'vitest';

const tmp = (name: string) => mkdtempSync(path.join(tmpdir(), `cockpit-${name}-`));
let script = '';

beforeAll(async () => {
  const out = tmp('bundlebuild');
  script = path.join(out, 'cockpit-bundle.js');
  await build({ entryPoints: [path.resolve(__dirname, 'main.ts')], outfile: script, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** A committed repo at the given version, with a few tracked files. */
function testRepo(version = '1.2.3'): string {
  const repo = tmp('bundlerepo');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Tester');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'cockpit', version }, null, 2));
  writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\ndist/\n.work/\ntest-results/\n');
  mkdirSync(path.join(repo, 'src', 'core'), { recursive: true });
  writeFileSync(path.join(repo, 'src', 'core', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(path.join(repo, 'README.md'), '# test\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  return repo;
}

function runBundle(repo: string) {
  const home = tmp('bundlehome');
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('COCKPIT_')));
  const r = spawnSync(process.execPath, [script], { cwd: repo, env: { ...base, HOME: home, USERPROFILE: home }, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** File names in a zip, from its central directory. */
function zipEntries(file: string): string[] {
  const buf = readFileSync(file);
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    names.push(buf.toString('utf8', p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

const zipsIn = (dir: string) => readdirSync(dir).filter((n) => n.endsWith('.zip'));

describe('bundle', () => {
  it('writes cockpit-<version>-<short sha>.zip in the repo root of a clean repo', () => {
    const repo = testRepo('1.2.3');
    const sha = git(repo, 'rev-parse', '--short', 'HEAD');
    const r = runBundle(repo);
    expect(r.code, r.out).toBe(0);
    expect(zipsIn(repo)).toEqual([`cockpit-1.2.3-${sha}.zip`]);
  });

  it('holds exactly the tracked files of HEAD, and nothing from the working tree or .git', () => {
    const repo = testRepo();
    for (const dir of ['node_modules/x', 'dist', '.work/COCKPIT-1', 'test-results']) {
      mkdirSync(path.join(repo, dir), { recursive: true });
      writeFileSync(path.join(repo, dir, 'f.txt'), 'x');
    }
    writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'stray.txt\n');
    writeFileSync(path.join(repo, 'stray.txt'), 'untracked');
    const r = runBundle(repo);
    expect(r.code, r.out).toBe(0);
    const entries = zipEntries(path.join(repo, zipsIn(repo)[0]));
    const files = entries.filter((n) => !n.endsWith('/') && !n.startsWith('skills/') && n !== 'SETUP.md');
    expect(files.sort()).toEqual(git(repo, 'ls-files').split('\n').sort());
    expect(entries.some((n) => /^(\.git|node_modules|dist|\.work|test-results)\//.test(n) || n === 'stray.txt')).toBe(false);
    expect(entries).toContain('SETUP.md');
  });

  it('stops with the changed files named when the tree is not clean', () => {
    const repo = testRepo();
    writeFileSync(path.join(repo, 'README.md'), '# changed\n');
    writeFileSync(path.join(repo, 'new-file.ts'), 'x');
    const r = runBundle(repo);
    expect(r.code).toBe(1);
    expect(r.out).toContain('README.md');
    expect(r.out).toContain('new-file.ts');
    expect(zipsIn(repo)).toEqual([]);
  });
});
