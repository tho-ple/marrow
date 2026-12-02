import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, openSpec, waitForText, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());
const say = async (page: Page, text: string) => {
  const box = page.locator('.draft .composer-input, .chat:not(.hidden) .composer-input').last();
  await box.fill(text);
  await box.press('Enter');
};
const start = async (git: boolean) => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n' } }], env: { COCKPIT_CHAT_STUB: '1' } });
  const repo = path.join(c.projects, 'shop');
  writeFileSync(path.join(repo, 'a.ts'), 'mine, not committed');
  if (git) {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: repo });
  }
  await c.page.setViewportSize({ width: 1500, height: 950 });
  await openSpec(c.page, 'K-1');
  return { page: c.page, a: path.join(repo, 'a.ts'), b: path.join(repo, 'b.ts') };
};
const view = (page: Page) => page.evaluate(() => (window as any).__cockpit.state.view as string);

test('a turn’s files can be put back, and the undo taken back (UNDO-1)', async () => {
  const { page, a, b } = await start(true);
  await say(page, '/write a.ts claude');
  await expect(page.locator('.turn-undo')).toHaveText(['Undo 1 file']);
  await say(page, '/write b.ts new');
  await expect(page.locator('.turn-undo')).toHaveCount(2);
  // A turn that changes nothing offers nothing.
  await say(page, 'hello');
  await waitForText(page, await view(page), 'stub got: hello');
  await page.waitForTimeout(800);
  await expect(page.locator('.turn-undo')).toHaveCount(2);

  await page.locator('.turn-undo').first().click();
  await expect(page.locator('.undo-files li')).toHaveText(['a.tsput back', 'b.tsdeleted']);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'q2-undo.png') });
  await page.locator('.undo .primary').click();
  await expect.poll(() => readFileSync(a, 'utf8')).toBe('mine, not committed');
  expect(existsSync(b)).toBe(false);
  await page.locator('.toast button', { hasText: 'Take it back' }).click();
  await page.locator('.undo .primary').click();
  await expect.poll(() => existsSync(b)).toBe(true);
  expect(readFileSync(a, 'utf8')).toBe('claude');
});

test('an undo stops when a file changed after the list was shown (UNDO-1)', async () => {
  const { page, a } = await start(true);
  await say(page, '/write a.ts claude');
  await page.locator('.turn-undo').click();
  await expect(page.locator('.undo-files li')).toHaveCount(1);
  writeFileSync(a, 'edited by me');
  await page.locator('.undo .primary').click();
  await expect(page.locator('.undo .error')).toHaveText('Files changed in the meantime. Look again.');
  expect(readFileSync(a, 'utf8')).toBe('edited by me');
});

test('without git a chat works as before, with no undo (UNDO-1)', async () => {
  const { page, a } = await start(false);
  await say(page, '/write a.ts claude');
  await waitForText(page, await view(page), 'Wrote a.ts.');
  await page.waitForTimeout(800);
  await expect(page.locator('.turn-undo')).toHaveCount(0);
  expect(readFileSync(a, 'utf8')).toBe('claude');
});
