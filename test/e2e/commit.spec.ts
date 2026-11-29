import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { activeView, glanceButton, launch, openSpec, waitForText, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

const git = (repo: string, ...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });

test('a step that leaves code changed proposes a commit; I tick what I viewed and commit, ticks optional', async () => {
  c = await launch({
    items: [{ key: 'K-1', repo: 'shop', title: 'Export orders', phase: 'build' }],
    setup: (_data, projects) => {
      const repo = path.join(projects, 'shop');
      git(repo, 'init', '-q', '-b', 'main');
      git(repo, 'config', 'user.email', 'test@example.invalid');
      git(repo, 'config', 'user.name', 'test');
      writeFileSync(path.join(repo, '.gitignore'), '.work/\n');
      mkdirSync(path.join(repo, 'src'));
      writeFileSync(path.join(repo, 'src', 'orders.ts'), 'export const orders = [];\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-q', '-m', 'base');
    },
  });
  const { page } = c;
  const repo = path.join(c.projects, 'shop');

  // A step runs and changes code (written here, as the session would), then ends.
  await openSpec(page, 'K-1');
  await glanceButton(page, 'start session').click();
  await expect.poll(() => activeView(page)).not.toBeNull();
  const tab = await activeView(page);
  await waitForText(page, tab, 'stub got: Work on K-1: build it from .work/K-1/spec.md.');
  writeFileSync(path.join(repo, 'src', 'orders.ts'), 'export const orders = [];\nexport const toCsv = () => "";\n');
  writeFileSync(path.join(repo, 'src', 'export.ts'), 'export const button = true;\n');
  await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
  await page.keyboard.press('Control+C');

  const proposed = page.locator('.toast', { hasText: 'K-1: 2 files changed. Commit proposed' });
  await expect(proposed).toHaveCount(1, { timeout: 20_000 });
  await proposed.locator('button:has-text("Review")').click();

  // The diff shows the next commit, with Claude's draft (fences cleaned off).
  const box = page.locator('.commit-box');
  await expect(box.locator('strong')).toHaveText('Commit 2 files');
  await expect(box.locator('textarea')).toHaveValue('Add the export button\n\nOrders can be downloaded as CSV.', { timeout: 15_000 });
  await expect(page.locator('.diff-scope')).toHaveText('Next commit');
  await expect(page.locator('.dviewed-count')).toHaveText('0/2 viewed');

  // Ticking a file folds it away; a change to it brings it back.
  const orders = page.locator('details.dfile[data-path="src/orders.ts"]');
  await orders.locator('summary').click();
  await expect(orders).toHaveAttribute('open', '');
  await orders.locator('.dviewed input').check();
  await expect(page.locator('details.dfile[data-path="src/orders.ts"].viewed')).toHaveCount(1);
  await expect(page.locator('details.dfile[data-path="src/orders.ts"]')).not.toHaveAttribute('open', '');
  await expect(page.locator('.dviewed-count')).toHaveText('1/2 viewed');
  writeFileSync(path.join(repo, 'src', 'orders.ts'), 'export const orders = [];\nexport const toCsv = () => "a,b";\n');
  await expect(page.locator('.dviewed-count')).toHaveText('0/2 viewed', { timeout: 10_000 });
  await page.locator('details.dfile[data-path="src/orders.ts"] .dviewed input').check();

  // export.ts stays unticked: the commit doesn't wait for ticks.
  await box.locator('button:has-text("Commit")').click();
  await expect(page.locator('.toast', { hasText: /Committed [0-9a-f]+: Add the export button/ })).toHaveCount(1);
  expect(git(repo, 'log', '-1', '--format=%B')).toContain('Add the export button\n\nOrders can be downloaded as CSV.');
  expect(git(repo, 'status', '--porcelain')).toBe('');
  await expect(page.locator('.commit-box')).toHaveCount(0);
  await expect(page.locator('.diff-scope')).toHaveText('Uncommitted changes');
});
