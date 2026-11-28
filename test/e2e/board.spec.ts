import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { activeView, card, launch, openClaudeTab, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

test('cards show their work item; an ad-hoc session dragged onto one belongs to it; a click jumps to its tab', async () => {
  c = await launch({
    items: [
      { key: 'K-1', repo: 'shop', title: 'Export orders', phase: 'testplan' },
      { key: 'K-2', repo: 'shop', title: 'Fix login', track: 'bug', phase: 'reproduce' },
    ],
  });
  const { page } = c;
  await expect(card(page, 'K-1').locator('.title')).toHaveText('Export orders');
  await expect(card(page, 'K-1').locator('.card-meta')).toHaveText('feature · testplan1/8');
  await expect(card(page, 'K-2').locator('.card-meta')).toHaveText('bug · reproduce0/6');
  await expect(card(page, 'K-1').locator('.next-label')).toHaveText('next: /testplan');

  const tab = await openClaudeTab(page, 'shop', 'look around');
  await page.click('.tab.board-tab');
  const adhoc = page.locator('.card.adhoc');
  await expect(adhoc).toHaveCount(1);
  await expect(adhoc.locator('.title')).toHaveText('look around');

  await adhoc.dragTo(card(page, 'K-1'));
  await expect(page.locator('.card.adhoc')).toHaveCount(0);
  await expect(card(page, 'K-1').locator('.session .s-name')).toHaveText('look around');
  const links = JSON.parse(readFileSync(path.join(c.data, 'links.json'), 'utf8'));
  expect(Object.values(links.attach)).toEqual(['K-1']);

  await card(page, 'K-1').locator('.title').click();
  await expect.poll(() => activeView(page)).toBe(tab);
});

test('an archived card leaves the board and comes back when restored', async () => {
  c = await launch({ items: [{ key: 'K-9', repo: 'shop', title: 'Finished thing', phase: 'done' }] });
  const { page } = c;
  const before = readFileSync(path.join(c.projects, 'shop', '.work', 'K-9', 'task.md'), 'utf8');
  await expect(card(page, 'K-9').locator('.next-label')).toHaveText('done · archive');
  await card(page, 'K-9').locator('button:has-text("archive")').click();
  await expect(card(page, 'K-9')).toHaveCount(0);

  await page.click('#open-archive');
  const row = page.locator('.archive li.row', { hasText: 'K-9' });
  await expect(row).toContainText('Finished thing');
  await row.locator('button:has-text("Restore")').click();
  await expect(card(page, 'K-9')).toHaveCount(1);
  expect(readFileSync(path.join(c.projects, 'shop', '.work', 'K-9', 'task.md'), 'utf8')).toBe(before);
  expect(existsSync(path.join(c.data, 'items.json'))).toBe(true);
});
