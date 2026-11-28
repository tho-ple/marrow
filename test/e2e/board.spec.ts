import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { activeView, card, launch, openClaudeTab, sessionCards, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

test('each session is its own card; work items sit beside the board; a session dragged onto one belongs to it (ATT-1, SES-5)', async () => {
  c = await launch({
    items: [
      { key: 'K-1', repo: 'shop', title: 'Export orders', phase: 'testplan' },
      { key: 'K-2', repo: 'tools', title: 'Fix login', track: 'bug', phase: 'reproduce' },
    ],
  });
  const { page } = c;
  await expect(card(page, 'K-1').locator('.title')).toHaveText('Export orders');
  // FLOW-4: phases saved under the old workflow load as work; there are only spec and work.
  await expect(card(page, 'K-1').locator('.card-meta')).toHaveText('work1/2');
  await expect(card(page, 'K-2').locator('.card-meta')).toHaveText('work1/2');
  await expect(card(page, 'K-1').locator('.next-label')).toHaveText('work: up to the agent');
  await expect(page.locator('.lanes .card')).toHaveCount(0); // no session, no card

  // A new session joins its folder's active work item by default; unticked, it joins none.
  await page.click('#new-claude');
  await page.fill('.picker input[type=text]', 'shop');
  await expect(page.locator('.picker .join')).toContainText('join K-1');
  await page.locator('.picker .join input').uncheck();
  const before = await page.evaluate(() => (window as any).__cockpit.state.order.length);
  await page.click('.picker button.primary');
  await page.waitForFunction((n) => (window as any).__cockpit.state.order.length > n, before);
  await page.click('.tab.board-tab');
  const loose = sessionCards(page, '');
  await expect(loose).toHaveCount(1);
  await expect(loose.locator('.no-item')).toHaveText('no work item');

  // Drag once the session has settled (a re-render mid-drag drops the drag).
  await expect(loose.locator('.dot.s-ready')).toHaveCount(1);
  await loose.dragTo(card(page, 'K-1'));
  await expect(sessionCards(page, '')).toHaveCount(0);
  await expect(sessionCards(page, 'K-1')).toHaveCount(1);
  await expect(sessionCards(page, 'K-1').locator('.item-chip')).toHaveText('K-1work');
  await expect(card(page, 'K-1').locator('.item-sessions .dot')).toHaveCount(1);
  const links = JSON.parse(readFileSync(path.join(c.data, 'links.json'), 'utf8'));
  expect(Object.values(links.attach)).toEqual(['K-1']);

  // A second session in the same folder joins K-1 by itself; each has its own card.
  const tab = await openClaudeTab(page, 'shop');
  await page.click('.tab.board-tab');
  await expect(sessionCards(page, 'K-1')).toHaveCount(2);
  await page.locator(`.card[data-key="K-1"]`).last().click();
  await expect.poll(async () => (await activeView(page)) !== 'board').toBe(true);
  void tab;
});

test('one active work item per branch: starting a second parks the first (WIP-1)', async () => {
  c = await launch({
    items: [
      { key: 'K-1', repo: 'shop', title: 'First', phase: 'spec' },
      { key: 'K-2', repo: 'shop', title: 'Second', phase: 'spec' },
    ],
  });
  const { page } = c;
  // Both active on main (made before the rule): the sidebar says so.
  await expect(page.locator('.wip-warn')).toContainText('2 work items active on main');
  await card(page, 'K-2').locator('button:has-text("start")').first().click();
  await expect(page.locator('.modal .confirm')).toContainText('Park K-1');
  await page.locator('.modal button.primary').click();
  await expect(page.locator('.wip-warn')).toHaveCount(0);
  await expect(card(page, 'K-1')).toHaveClass(/backlog/);
  const task = readFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'task.md'), 'utf8');
  expect(task).toMatch(/state: backlog/);
  expect(task).toMatch(/parked for K-2/);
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

test('a work item in any step can be cancelled from its card in one confirm, and restored', async () => {
  c = await launch({ items: [{ key: 'K-3', repo: 'shop', title: 'Not needed after all', phase: 'build' }] });
  const { page } = c;
  const task = () => readFileSync(path.join(c.projects, 'shop', '.work', 'K-3', 'task.md'), 'utf8');
  await card(page, 'K-3').locator('button[title^="Cancel work item"]').click();
  // One confirm, then it leaves the board.
  await expect(page.locator('.modal .confirm')).toContainText('Cancel K-3');
  await page.locator('.modal button.primary.danger').click();
  await expect(card(page, 'K-3')).toHaveCount(0);
  expect(task()).toMatch(/· work · cancelled\n/);
  expect(task()).toMatch(/phase: build/);

  await page.click('#open-archive');
  await page.locator('.archive li.row', { hasText: 'K-3' }).locator('button:has-text("Restore")').click();
  await expect(card(page, 'K-3').locator('.phase')).toHaveText('work');
});

test('dismissing the cancel confirm keeps the work item', async () => {
  c = await launch({ items: [{ key: 'K-4', repo: 'shop', phase: 'spec' }] });
  const { page } = c;
  await card(page, 'K-4').locator('button[title^="Cancel work item"]').click();
  await page.locator('.modal .confirm button:text-is("Cancel")').click();
  await expect(page.locator('.modal')).toHaveCount(0);
  await expect(card(page, 'K-4')).toHaveCount(1);
});
