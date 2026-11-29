import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { activeView, launch, openClaudeTab, tabIds, termText, waitForText, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

test('a Claude tab and a PowerShell tab work like a normal terminal: output, input, resize', async () => {
  c = await launch({ setup: (_d, projects) => mkdirSync(path.join(projects, 'alpha')) });
  const { page, app } = c;

  const tab = await openClaudeTab(page, 'alpha');
  await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
  await page.keyboard.type('hello there');
  await page.keyboard.press('Enter');
  await waitForText(page, tab, 'stub got: hello there');
  expect(c.prompts().map((p) => p.prompt)).toContain('hello there');
  expect(c.prompts()[0].cwd.toLowerCase()).toBe(path.join(c.projects, 'alpha').toLowerCase());

  const before = await page.evaluate((t) => (window as any).__cockpit.termSize(t), tab);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600));
  await expect.poll(() => page.evaluate((t) => (window as any).__cockpit.termSize(t).cols, tab)).not.toBe(before.cols);

  await page.click('#new-shell');
  await page.fill('.picker input[type=text]', 'alpha');
  await page.click('.picker button.primary');
  await expect.poll(async () => (await tabIds(page)).length).toBe(2);
  await expect.poll(() => activeView(page)).not.toBe(tab);
  const shell = await activeView(page);
  await page.waitForFunction((t) => /PS [\s\S]*>/.test((window as any).__cockpit.termText(t)), shell, { timeout: 30_000 });
  await page.locator(`.term[data-tab="${shell}"] .xterm`).click();
  await page.keyboard.type('Write-Output ("cock" + "pit" + 42)');
  await page.keyboard.press('Enter');
  await waitForText(page, shell, 'cockpit42', 20_000);
});

test('closing a running tab asks first; closing an ended one does not', async () => {
  c = await launch({ setup: (_d, projects) => mkdirSync(path.join(projects, 'beta')) });
  const { page } = c;
  const tab = await openClaudeTab(page, 'beta');

  // A session without a spec has the whole middle; Close sits in its glance.
  await page.click('.glance button:text-is("Close")');
  await expect(page.locator('.modal h2')).toHaveText('Close session?');
  await page.click('.modal button:has-text("Cancel")');
  expect(await tabIds(page)).toContain(tab);
  await page.click('.glance button:text-is("Close")');
  await page.click('.modal button.primary:has-text("Close")');
  await expect.poll(() => tabIds(page)).not.toContain(tab);

  const ended = await openClaudeTab(page, 'beta');
  await page.locator(`.term[data-tab="${ended}"] .xterm`).click();
  await page.keyboard.press('Control+C'); // the stub exits on ^C
  await waitForText(page, ended, 'process ended');
  await page.click('.glance button:text-is("Close")');
  await expect(page.locator('.modal')).toHaveCount(0);
  await expect.poll(() => tabIds(page)).not.toContain(ended);
  expect(await termText(page, ended)).toBe('');
});
