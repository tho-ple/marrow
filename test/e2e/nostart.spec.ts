import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { card, launch, type Launched } from './app';

// COCKPITCOCKP-1: no sessions start on their own.

let c: Launched;
test.afterEach(async () => c?.close());

/** Claude tabs only: a work item's docs tab is not a session. */
const claudeTabs = (page: Launched['page']) => page.evaluate(() => [...(window as any).__cockpit.state.tabs.values()].filter((t: any) => t.kind === 'claude').length as number);
const editorCalls = (data: string) => {
  const log = path.join(data, 'editor-calls.jsonl');
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { file: string }) : [];
};

test('a restart with open work items shows only the board (OPEN-3)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop' }, { key: 'K-2', repo: 'shop', phase: 'work' }, { key: 'K-3', repo: 'shop', noTicket: true }] });
  const { page } = c;
  await expect(card(page, 'K-3')).toHaveCount(1);
  await page.waitForTimeout(1500);
  expect(await claudeTabs(page)).toBe(0);
  expect(c.prompts()).toEqual([]);
});

test('an item created without text asks for a ticket; once ticket.md has text it offers /spec (OPEN-1, TICK-1, TICK-2)', async () => {
  c = await launch({ setup: (_d, projects) => mkdirSync(path.join(projects, 'shop'), { recursive: true }) });
  const { page } = c;
  await page.click('#new-item');
  await page.fill('.intake input[placeholder="Filter repos…"]', 'shop');
  await page.fill('.intake input[placeholder^="Title"]', 'Fix login');
  await expect(page.locator('.intake .preview')).toContainText('SHOP-1');
  await expect(page.locator('.intake .actions button')).toHaveText(['Cancel', 'Create']);
  await page.screenshot({ path: test.info().outputPath('intake.png') });
  await page.click('.intake button:text-is("Create")');

  const item = card(page, 'SHOP-1');
  await expect(item.locator('.next-label')).toHaveText('No ticket yet');
  await expect(item.locator('.next-actions button').first()).toHaveText('add ticket');
  await expect(page.locator('button:has-text("start /spec")')).toHaveCount(0);
  expect(await claudeTabs(page)).toBe(0);
  await page.screenshot({ path: test.info().outputPath('card-no-ticket.png') });

  // Opening it shows its docs: the overview says the same, still nothing starts.
  await item.click();
  await expect(page.locator('.ov-now')).toContainText('No ticket yet');
  await expect(page.locator('.ov-act')).toHaveText('add ticket');
  await page.screenshot({ path: test.info().outputPath('overview-no-ticket.png') });
  await expect(page.locator('button:has-text("start /spec")')).toHaveCount(0);
  expect(await claudeTabs(page)).toBe(0);

  const ticket = path.join(c.projects, 'shop', '.work', 'SHOP-1', 'ticket.md');
  expect(existsSync(ticket)).toBe(false);
  await page.click('.ov-act');
  await expect.poll(() => existsSync(ticket)).toBe(true);
  await expect.poll(() => editorCalls(c.data).map((e) => e.file.toLowerCase())).toContain(ticket.toLowerCase());
  expect(await claudeTabs(page)).toBe(0);

  writeFileSync(ticket, 'Login fails after a password reset.\n');
  await expect(page.locator('.ov-act')).toHaveText('start /spec', { timeout: 2000 });
  await page.screenshot({ path: test.info().outputPath('overview-with-ticket.png') });
  await page.click('.tab.board-tab');
  await expect(item.locator('.next-actions button').first()).toHaveText('start /spec', { timeout: 2000 });
  expect(c.prompts()).toEqual([]);
});

test('opening a work item any way opens no Claude tab (OPEN-2)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop' }, { key: 'K-2', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n' } }] });
  const { page } = c;
  for (const key of ['K-1', 'K-2']) {
    await card(page, key).click();
    await expect(page.locator('.pane-overview')).toBeVisible();
    await page.click('.tab.board-tab');
    await card(page, key).locator('button[title="Docs"]').click();
    await page.click('.tab.board-tab');
    await card(page, key).locator('button[title="Details: sessions, move to a step, log"]').click();
    await page.click('.modal button:text-is("Docs")');
    await page.click('.tab.board-tab');
  }
  await page.waitForTimeout(800);
  expect(await claudeTabs(page)).toBe(0);
  expect(c.prompts()).toEqual([]);
});

test('comments sent with no live session stay in the tray; only the toast button starts a session (START-1)', async () => {
  const SPEC = '# Spec\n\n## Login\n\nFirst paragraph about login.\n';
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': SPEC } }] });
  const { page } = c;
  await card(page, 'K-1').click();
  await page.click('.ov-strip .doc-link:has-text("spec")');
  await expect(page.locator('.pane-content')).toContainText('First paragraph about login.');
  await page.evaluate(() => {
    const p = [...document.querySelectorAll('.pane-content .markdown p')].find((x) => x.textContent?.includes('First paragraph'))!;
    const r = document.createRange();
    r.selectNodeContents(p);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.click('.sel-btn');
  await page.fill('.pane-pop textarea', 'What about SSO?');
  await page.click('.pane-pop button:has-text("Add comment")');
  await page.click('.tray-head button:has-text("Send")');

  const t = page.locator('.toast', { hasText: 'No live session' });
  await expect(t).toHaveCount(1);
  await page.waitForTimeout(800);
  expect(await claudeTabs(page)).toBe(0);
  await expect(page.locator('.tray-list li')).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('comments-toast.png') });

  await t.locator('button:has-text("start session with comments")').click();
  await expect.poll(() => claudeTabs(page)).toBe(1);
  await expect.poll(() => c.prompts().length).toBe(1);
  expect(c.prompts()[0].prompt).toContain('What about SSO?');
  expect(c.prompts()[0].cwd.toLowerCase()).toBe(path.join(c.projects, 'shop').toLowerCase());
  await expect(page.locator('.tray-list li')).toHaveCount(0);
});
