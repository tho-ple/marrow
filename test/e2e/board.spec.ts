import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

test('work items run in parallel; folders made outside Marrow show up by themselves, in one shape', async () => {
  c = await launch({
    items: [
      { key: 'K-1', repo: 'shop', title: 'First', phase: 'spec' },
      { key: 'K-2', repo: 'shop', title: 'Second', phase: 'build' },
    ],
    // Made by an agent in a terminal, never registered: no task.md, just a spec.
    setup: (_data, projects) => {
      mkdirSync(path.join(projects, 'shop', '.work', 'K-3'), { recursive: true });
      writeFileSync(path.join(projects, 'shop', '.work', 'K-3', 'spec.md'), '# Spec: Status at a glance (K-3)\n');
    },
  });
  const { page } = c;
  await expect(card(page, 'K-3').locator('.title')).toHaveText('Status at a glance');
  await expect(page.locator('.wip-warn, .item.backlog')).toHaveCount(0);
  // Every card the same way: phase, progress, next line; no park, no waiting.
  for (const k of ['K-1', 'K-2']) await expect(card(page, k).locator('.next-actions button').first()).toHaveText(/^start/);
  // K-3 has a spec but no ticket: /spec isn't offered (COCKPITCOCKP-1 TICK-1).
  await expect(card(page, 'K-3').locator('.next-actions button').first()).toHaveText('add ticket');
  const task2 = readFileSync(path.join(c.projects, 'shop', '.work', 'K-2', 'task.md'), 'utf8');
  expect(task2).toMatch(/phase: work/);
  expect(task2).not.toMatch(/track:/);

  // Both start without asking; side by side in one folder, each offers its own worktree.
  await card(page, 'K-1').locator('button:has-text("start")').first().click();
  await page.click('.tab.board-tab');
  await card(page, 'K-2').locator('button:has-text("start")').first().click();
  await page.click('.tab.board-tab');
  await expect(page.locator('.modal')).toHaveCount(0);
  await expect(card(page, 'K-1').locator('.side-by-side')).toContainText('same folder as K-2');
  await expect(card(page, 'K-2').locator('.side-by-side button')).toHaveText('own worktree');

  // A folder that appears while Marrow runs joins the board too.
  mkdirSync(path.join(c.projects, 'shop', '.work', 'K-4'), { recursive: true });
  writeFileSync(path.join(c.projects, 'shop', '.work', 'K-4', 'ticket.md'), '# K-4: Fix login\n');
  await expect(card(page, 'K-4').locator('.title')).toHaveText('Fix login');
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
  // Harmonized when it loaded: the old step folds into work, and cancelling keeps it.
  expect(task()).toMatch(/phase: work/);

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

test('archived items with work left stay in sight as parked: restore one, mark one done', async () => {
  c = await launch({
    items: [
      { key: 'K-1', repo: 'shop', title: 'Open one', phase: 'work' },
      { key: 'K-3', repo: 'shop', title: 'Bundle for a second machine', phase: 'build', archived: true },
      { key: 'K-6', repo: 'shop', title: 'Commit fails on a staged deletion', phase: 'spec', archived: true },
      { key: 'K-9', repo: 'shop', title: 'Finished long ago', phase: 'done', archived: true },
    ],
  });
  const { page } = c;
  const group = page.locator('.item-group');
  await expect(group.locator('h4')).toHaveText('shop · 1 open · 2 parked');
  // At a glance, folded: how many and which.
  const parked = page.locator('details.parked');
  await expect(parked.locator('summary')).toContainText('⏸ 2 parked with work left');
  await expect(parked.locator('.parked-keys')).toHaveText(/^K-(3|6), K-(3|6)$/);
  await expect(parked.locator('.parked-row')).toHaveCount(0);
  await page.screenshot({ path: path.join('test-results', 'parked-folded.png') });

  await parked.locator('summary').click();
  await expect(parked.locator('.parked-row[data-key="K-6"] .parked-meta')).toContainText('stopped in spec');
  await expect(parked.locator('.parked-row[data-key="K-3"] .parked-meta')).toContainText('stopped in work');
  await page.screenshot({ path: path.join('test-results', 'parked-open.png') });

  await parked.locator('.parked-row[data-key="K-6"] button', { hasText: 'restore' }).click();
  await expect(card(page, 'K-6')).toBeVisible();
  await expect(group.locator('h4')).toHaveText('shop · 2 open · 1 parked');
  // Still unfolded after the board re-rendered.
  await parked.locator('.parked-row[data-key="K-3"] button', { hasText: 'done' }).click();
  await expect(page.locator('details.parked')).toHaveCount(0);
  await expect(group.locator('h4')).toHaveText('shop · 2 open');
  expect(readFileSync(path.join(c.projects, 'shop', '.work', 'K-3', 'task.md'), 'utf8')).toMatch(/phase: done[\s\S]*work · done · while parked/);
});
