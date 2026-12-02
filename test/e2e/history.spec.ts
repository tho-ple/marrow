import { expect, test } from '@playwright/test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, openSpec, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

test('an overwritten spec can be compared and restored, and the restore taken back (HIST-1)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', docs: { 'spec.md': '# Spec\n\nKeep this line.\n' } }] });
  const { page } = c;
  await page.setViewportSize({ width: 1500, height: 950 });
  const file = path.join(c.projects, 'shop', '.work', 'K-1', 'spec.md');
  await openSpec(page, 'K-1');
  await expect(page.locator('.pane-content')).toContainText('Keep this line.');
  // The agent overwrites it while Marrow watches.
  writeFileSync(file, '# Spec\n\nSomething else.\n');
  await expect(page.locator('.pane-content')).toContainText('Something else.');
  await page.locator('.doc-history').click();
  await expect(page.locator('.hist-list li')).toHaveCount(2);
  await expect(page.locator('.hist-body .dl.del')).toHaveText('- Keep this line.');
  await expect(page.locator('.hist-body .dl.add')).toHaveText('+ Something else.');
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'q2-history.png') });
  await page.locator('.hist .primary').click();
  await expect(page.locator('.pane-content')).toContainText('Keep this line.');
  expect(readFileSync(file, 'utf8')).toBe('# Spec\n\nKeep this line.\n');
  // Going back is a version too: nothing is lost by restoring.
  await page.locator('.doc-history').click();
  await expect(page.locator('.hist-list li')).toHaveCount(3);
  await expect(page.locator('.hist-body .dl.add')).toHaveText('+ Keep this line.');
});

test('a deleted artifact shows on the overview and comes back (HIST-1)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n', 'design.md': '# Design\n\nThe idea.\n' } }] });
  const { page } = c;
  const file = path.join(c.projects, 'shop', '.work', 'K-1', 'design.md');
  await openSpec(page, 'K-1');
  // Kept although I never opened it.
  await expect.poll(() => page.evaluate(() => (window as any).cockpit.docHistory((window as any).__cockpit.state.board.items[0].id, '.work/K-1/design.md').then((x: any) => x.versions.length))).toBe(1);
  rmSync(file);
  await page.locator('[data-art="#changes"]').click();
  await page.locator('.doctab.k-overview').click();
  await expect(page.locator('.ov-lost')).toContainText('design.md');
  await page.locator('.ov-lost button').click();
  await expect(page.locator('.hist-body')).toContainText('The idea.');
  await page.locator('.hist .primary').click();
  await expect.poll(() => existsSync(file)).toBe(true);
});

test('history writes only an item’s own artifacts', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n' } }] });
  const r = await c.page.evaluate(async () => {
    const id = (window as any).__cockpit.state.board.items[0].id;
    const api = (window as any).cockpit;
    return Promise.all(['.work/K-1/task.md', '.work/K-1/../../x.md', 'README.md', '.work/K-2/spec.md'].map((rel) => api.restoreDoc(id, rel, '20261201T000000000Z')));
  });
  expect(r).toEqual([false, false, false, false]);
});
