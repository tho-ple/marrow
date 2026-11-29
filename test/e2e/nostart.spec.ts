import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { card, launch, openSpec, type Launched } from './app';

// COCKPITCOCKP-1: no sessions start on their own.

let c: Launched;
test.afterEach(async () => c?.close());

const claudeTabs = (page: Launched['page']) => page.evaluate(() => [...(window as any).__cockpit.state.tabs.values()].filter((t: any) => t.kind === 'claude').length as number);
const editorCalls = (data: string) => {
  const log = path.join(data, 'editor-calls.jsonl');
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { file: string }) : [];
};

test('a restart with open specs shows only the explorer (OPEN-3)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop' }, { key: 'K-2', repo: 'shop', phase: 'work' }, { key: 'K-3', repo: 'shop', noTicket: true }] });
  const { page } = c;
  await expect(card(page, 'K-3')).toHaveCount(1);
  await page.waitForTimeout(1500);
  expect(await claudeTabs(page)).toBe(0);
  expect(c.prompts()).toEqual([]);
});

test('a spec created without text asks for a ticket; once ticket.md has text it offers /spec (OPEN-1, TICK-1, TICK-2)', async () => {
  c = await launch({ setup: (_d, projects) => mkdirSync(path.join(projects, 'shop'), { recursive: true }) });
  const { page } = c;
  await page.click('#new-spec');
  await page.fill('.intake input[placeholder^="Folder"]', 'shop');
  await page.fill('.intake input[placeholder^="Title"]', 'Fix login');
  await expect(page.locator('.intake .preview')).toContainText('SHOP-1');
  await expect(page.locator('.intake .actions button')).toHaveText(['Cancel', 'Create', 'Create and start']);
  await page.click('.intake button:text-is("Create")');

  // It opens where it stands: the glance asks for a ticket, nothing starts.
  await expect(card(page, 'SHOP-1').locator('.why')).toHaveText('no ticket');
  await expect(page.locator('.glance .ov-now')).toContainText('No ticket yet');
  await expect(page.locator('.ov-act')).toHaveText('add ticket');
  await expect(page.locator('button:has-text("start /spec")')).toHaveCount(0);
  expect(await claudeTabs(page)).toBe(0);

  const ticket = path.join(c.projects, 'shop', '.work', 'SHOP-1', 'ticket.md');
  expect(existsSync(ticket)).toBe(false);
  await page.click('.ov-act');
  await expect.poll(() => existsSync(ticket)).toBe(true);
  await expect.poll(() => editorCalls(c.data).map((e) => e.file.toLowerCase())).toContain(ticket.toLowerCase());
  expect(await claudeTabs(page)).toBe(0);

  writeFileSync(ticket, 'Login fails after a password reset.\n');
  await expect(page.locator('.ov-act')).toHaveText('start /spec', { timeout: 3000 });
  await expect(card(page, 'SHOP-1').locator('.why')).toHaveCount(0);
  expect(c.prompts()).toEqual([]);
});

test('opening a spec any way opens no Claude session (OPEN-2)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop' }, { key: 'K-2', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n' } }] });
  const { page } = c;
  for (const key of ['K-1', 'K-2']) {
    await openSpec(page, key);
    await page.locator(`.branch:has(> .node.spec[data-key="${key}"]) [data-art="#overview"]`).click();
    await page.locator(`.branch:has(> .node.spec[data-key="${key}"]) [data-art="#changes"]`).click();
    await card(page, key).hover();
    await card(page, key).hover();
    await card(page, key).locator('.more').click();
    await page.click('.menu-pop button:has-text("Details and log")');
    await page.click('.modal button:text-is("Open spec")');
  }
  await page.keyboard.press('Control+k');
  await page.fill('.palette-q', 'K-2 spec');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  expect(await claudeTabs(page)).toBe(0);
  expect(c.prompts()).toEqual([]);
});

test('comments sent with no live session stay in the tray; only the toast button starts a session (START-1)', async () => {
  const SPEC = '# Spec\n\n## Login\n\nFirst paragraph about login.\n';
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': SPEC } }] });
  const { page } = c;
  await openSpec(page, 'K-1');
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

  await t.locator('button:has-text("start session with comments")').click();
  await expect.poll(() => claudeTabs(page)).toBe(1);
  await expect.poll(() => c.prompts().length).toBe(1);
  expect(c.prompts()[0].prompt).toContain('What about SSO?');
  expect(c.prompts()[0].cwd.toLowerCase()).toBe(path.join(c.projects, 'shop').toLowerCase());
  await expect(page.locator('.tray-list li')).toHaveCount(0);
  // The session sits under its spec.
  await expect(page.locator('.stab')).toHaveCount(1);
});
