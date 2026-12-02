import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, openSpec, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

async function start() {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n' } }] });
  const repo = path.join(c.projects, 'shop');
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['core.autocrlf', 'false']]) git('config', k, v);
  writeFileSync(path.join(repo, '.gitignore'), '.work/\n');
  writeFileSync(path.join(repo, 'a.ts'), 'a1\n');
  writeFileSync(path.join(repo, 'b.ts'), 'b1\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  writeFileSync(path.join(repo, 'a.ts'), 'a2\n');
  writeFileSync(path.join(repo, 'b.ts'), 'b2\n');
  writeFileSync(path.join(repo, 'new [x].ts'), 'n\n');
  const { page } = c;
  await page.setViewportSize({ width: 1500, height: 950 });
  await openSpec(page, 'K-1');
  await page.locator('[data-art="#changes"]').click();
  await expect(page.locator('.dfile')).toHaveCount(3);
  return { page, git, repo, file: (f: string) => page.locator(`.dfile[data-path="${f}"]`), read: (f: string) => readFileSync(path.join(repo, f), 'utf8') };
}

test('I commit only the files I ticked, also when another is staged (GIT-1)', async () => {
  const { page, git, file } = await start();
  git('add', 'b.ts');
  await expect(page.locator('.commit-box strong').first()).toHaveText('Commit 3 files');
  await file('b.ts').locator('.dtake input').uncheck();
  await expect(page.locator('.commit-box strong').first()).toHaveText('Commit 2 of 3 files');
  await page.locator('.commit-msg').fill('two of them');
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'q2-choose.png') });
  await page.locator('.commit-box button.primary').click();
  await expect(page.locator('.dfile')).toHaveCount(1);
  expect(git('show', '--name-only', '--format=%s', 'HEAD').trim().split('\n').filter(Boolean).sort()).toEqual(['a.ts', 'new [x].ts', 'two of them']);
  // The one I left out is as it was: changed and staged.
  expect(git('status', '--porcelain').trim()).toBe('M  b.ts');
});

test('with nothing ticked there is nothing to commit; a secret in a file I left out does not hold the rest (GIT-1, SEC-1)', async () => {
  const { page, git, repo, file } = await start();
  for (const f of ['a.ts', 'b.ts', 'new [x].ts']) await file(f).locator('.dtake input').uncheck();
  await expect(page.locator('.commit-box button.primary')).toBeDisabled();
  for (const f of ['a.ts', 'b.ts', 'new [x].ts']) await file(f).locator('.dtake input').check();
  writeFileSync(path.join(repo, '.env'), 'TOKEN=abc\n');
  await expect(page.locator('.commit-secrets')).toBeVisible();
  await file('.env').locator('.dtake input').uncheck();
  await expect(page.locator('.commit-secrets')).toBeHidden();
  await page.locator('.commit-msg').fill('without env');
  await page.locator('.commit-box button.primary').click();
  await expect(page.locator('.dfile')).toHaveCount(1);
  expect(git('ls-files').split('\n')).not.toContain('.env');
});

test('a discarded change and a discarded new file can be brought back (GIT-1)', async () => {
  const { page, file, read, repo } = await start();
  await file('a.ts').hover();
  await file('a.ts').locator('.ddiscard').click();
  await page.locator('.confirm button.primary').click();
  await expect(file('a.ts')).toHaveCount(0);
  expect(read('a.ts')).toBe('a1\n');
  await page.locator('.toast button', { hasText: 'Bring back' }).click();
  await expect(file('a.ts')).toHaveCount(1);
  expect(read('a.ts')).toBe('a2\n');

  await file('new [x].ts').hover();
  await file('new [x].ts').locator('.ddiscard').click();
  await page.locator('.confirm button.primary').click();
  await expect(file('new [x].ts')).toHaveCount(0);
  expect(existsSync(path.join(repo, 'new [x].ts'))).toBe(false);
  // Other work in between doesn't stand in the way.
  writeFileSync(path.join(repo, 'b.ts'), 'b3\n');
  await page.locator('.discarded summary').click();
  await page.locator('.discarded button').click();
  await expect(file('new [x].ts')).toHaveCount(1);
  expect([read('new [x].ts'), read('b.ts')]).toEqual(['n\n', 'b3\n']);
  await expect(page.locator('.discarded')).toHaveCount(0);
});
