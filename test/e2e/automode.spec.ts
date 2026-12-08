import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { launch, openClaudeTab, openSpec, waitForText, type Launched } from './app';

// AUTO-1: sessions start in auto unless I chose another mode in settings; chats and terminals alike.
let c: Launched;
test.afterEach(async () => c?.close());
const view = (page: Page) => page.evaluate(() => (window as any).__cockpit.state.view as string);
const pill = (page: Page) => page.locator('.chat:not(.hidden) .composer-pill:not(.ghost)');

test('a new chat and a new terminal start in auto by default', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n' } }], env: { COCKPIT_CHAT_STUB: '1' }, setup: (_d, p) => mkdirSync(path.join(p, 'tools')) });
  const { page } = c;
  await openSpec(page, 'K-1');
  await page.locator('.draft .composer-input').fill('hello');
  await page.keyboard.press('Enter');
  await waitForText(page, await view(page), 'stub got: hello (mode auto)');
  await expect(pill(page)).toHaveText('Auto');
  // Terminals get it on the command line, and the prompt stays clean.
  await page.evaluate(() => (window as any).cockpit.setSettings({ sessionUi: 'terminal' }));
  await openClaudeTab(page, 'tools', 'hi');
  const term = c.prompts().filter((p: any) => p.mode !== undefined);
  expect(term.map((p: any) => [p.prompt, p.mode])).toEqual([['hi', 'auto']]);
});

test('“Ask first” in settings is what new sessions start in', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n' } }], env: { COCKPIT_CHAT_STUB: '1' } });
  const { page } = c;
  await page.click('#open-settings');
  await page.locator('.form select.start-mode').selectOption('default');
  await page.locator('.form button.primary').click();
  await openSpec(page, 'K-1');
  await page.locator('.draft .composer-input').fill('hello');
  await page.keyboard.press('Enter');
  await waitForText(page, await view(page), 'stub got: hello (mode default)');
  await expect(pill(page)).toHaveText('Ask first');
});
