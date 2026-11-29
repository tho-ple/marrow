import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { card, glanceButton, launch, openSpec, sessionCards, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

test('a session without a spec is its own row; dragged onto a spec it belongs to it; a second one can join on start (IDE-1, SES-5)', async () => {
  c = await launch({
    items: [
      { key: 'K-1', repo: 'shop', title: 'Export orders', phase: 'testplan' },
      { key: 'K-2', repo: 'tools', title: 'Fix login', track: 'bug', phase: 'reproduce' },
    ],
  });
  const { page } = c;
  await expect(card(page, 'K-1').locator('.lbl')).toHaveText('Export orders');
  await expect(sessionCards(page, '')).toHaveCount(0);

  // From "❯ Session" a session is without a spec unless I tick the folder's spec.
  await page.click('#new-claude');
  await page.fill('.picker input[type=text]', 'shop');
  await expect(page.locator('.picker .join')).toContainText('part of K-1');
  await expect(page.locator('.picker .join input')).not.toBeChecked();
  await page.click('.picker button.primary');
  const loose = sessionCards(page, '');
  await expect(loose).toHaveCount(1);
  await expect(loose.locator('.tag.kind')).toHaveText('session');

  // Drag once the session has settled (a re-render mid-drag drops the drag).
  await expect(loose.locator('.dot.s-ready')).toHaveCount(1);
  await loose.dragTo(card(page, 'K-1'));
  await expect(sessionCards(page, '')).toHaveCount(0);
  await openSpec(page, 'K-1');
  await expect(sessionCards(page, 'K-1')).toHaveCount(1);
  const links = JSON.parse(readFileSync(path.join(c.data, 'links.json'), 'utf8'));
  expect(Object.values(links.attach)).toEqual(['K-1']);

  // Ticked in the picker, a second session joins K-1 from the start.
  await page.click('#new-claude');
  await page.fill('.picker input[type=text]', 'shop');
  await page.locator('.picker .join input').check();
  await page.click('.picker button.primary');
  await expect(sessionCards(page, 'K-1')).toHaveCount(2);
  await expect(page.locator('.stab')).toHaveCount(2);
});

test('specs run in parallel; folders made outside Marrow show up by themselves, in one shape', async () => {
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
  await expect(card(page, 'K-3').locator('.lbl')).toHaveText('Status at a glance');
  // K-3 has a spec but no ticket: /spec isn't offered (COCKPITCOCKP-1 TICK-1).
  await expect(card(page, 'K-3').locator('.why')).toHaveText('no ticket');
  await openSpec(page, 'K-3');
  await expect(page.locator('.glance button:has-text("start /spec")')).toHaveCount(0);
  const task2 = readFileSync(path.join(c.projects, 'shop', '.work', 'K-2', 'task.md'), 'utf8');
  expect(task2).toMatch(/phase: work/);
  expect(task2).not.toMatch(/track:/);

  // Both start without asking; side by side in one folder, each offers its own worktree.
  await openSpec(page, 'K-1');
  await glanceButton(page, 'start /spec').click();
  await expect(page.locator('.stab')).toHaveCount(1);
  await openSpec(page, 'K-2');
  await glanceButton(page, 'start session').click();
  await expect(page.locator('.stab')).toHaveCount(1);
  await expect(page.locator('.modal')).toHaveCount(0);
  await expect(page.locator('.glance .side-by-side')).toContainText('same folder as K-1');
  await openSpec(page, 'K-1');
  await expect(page.locator('.glance .side-by-side button')).toHaveText('own worktree');

  // A folder that appears while Marrow runs joins the explorer too.
  mkdirSync(path.join(c.projects, 'shop', '.work', 'K-4'), { recursive: true });
  writeFileSync(path.join(c.projects, 'shop', '.work', 'K-4', 'ticket.md'), '# K-4: Fix login\n');
  await expect(card(page, 'K-4').locator('.lbl')).toHaveText('Fix login');
});

test('an archived spec leaves the explorer and comes back from Open…', async () => {
  c = await launch({ items: [{ key: 'K-9', repo: 'shop', title: 'Finished thing', phase: 'done' }] });
  const { page } = c;
  const before = readFileSync(path.join(c.projects, 'shop', '.work', 'K-9', 'task.md'), 'utf8');
  await openSpec(page, 'K-9');
  await glanceButton(page, 'archive').click();
  await expect(card(page, 'K-9')).toHaveCount(0);

  await page.click('#open-spec');
  const row = page.locator('.archive li.row', { hasText: 'K-9' });
  await expect(row).toContainText('Finished thing');
  await row.locator('button:has-text("Restore")').click();
  await expect(card(page, 'K-9')).toHaveCount(1);
  expect(readFileSync(path.join(c.projects, 'shop', '.work', 'K-9', 'task.md'), 'utf8')).toBe(before);
  expect(existsSync(path.join(c.data, 'items.json'))).toBe(true);
});

test('a spec in any step can be parked in one confirm, and resumed', async () => {
  c = await launch({ items: [{ key: 'K-3', repo: 'shop', title: 'Not needed after all', phase: 'build' }] });
  const { page } = c;
  const task = () => readFileSync(path.join(c.projects, 'shop', '.work', 'K-3', 'task.md'), 'utf8');
  await card(page, 'K-3').hover();
  await card(page, 'K-3').hover();
  await card(page, 'K-3').locator('.more').click();
  await page.click('.menu-pop button:has-text("Park")');
  // One confirm, then it moves to Parked on the quiet line.
  await expect(page.locator('.modal .confirm')).toContainText('Park K-3');
  await page.locator('.modal button.primary.danger').click();
  await expect(card(page, 'K-3')).toHaveCount(0);
  await expect(page.locator('.quiet')).toContainText('1 parked');
  expect(task()).toMatch(/· work · cancelled\n/);
  // Harmonized when it loaded: the old step folds into work, and parking keeps it.
  expect(task()).toMatch(/phase: work/);

  await page.click('.quiet');
  await page.locator('.node.parked[data-key="K-3"] .resume').click();
  await expect(card(page, 'K-3')).toHaveCount(1);
  await expect.poll(() => c.prompts().map((p) => p.prompt).join('\n')).toContain('Pick up K-3');
});

test('dismissing the park confirm keeps the spec', async () => {
  c = await launch({ items: [{ key: 'K-4', repo: 'shop', phase: 'spec' }] });
  const { page } = c;
  await card(page, 'K-4').hover();
  await card(page, 'K-4').hover();
  await card(page, 'K-4').locator('.more').click();
  await page.click('.menu-pop button:has-text("Park")');
  await page.locator('.modal .confirm button:text-is("Cancel")').click();
  await expect(page.locator('.modal')).toHaveCount(0);
  await expect(card(page, 'K-4')).toHaveCount(1);
});

test('archived specs with work left stay on the quiet line as parked: resume one, mark one done (IDE-3)', async () => {
  c = await launch({
    items: [
      { key: 'K-1', repo: 'shop', title: 'Open one', phase: 'work' },
      { key: 'K-3', repo: 'shop', title: 'Bundle for a second machine', phase: 'build', archived: true },
      { key: 'K-6', repo: 'shop', title: 'Commit fails on a staged deletion', phase: 'spec', archived: true },
      { key: 'K-9', repo: 'shop', title: 'Finished long ago', phase: 'done', archived: true },
    ],
  });
  const { page } = c;
  // Folded: just how many.
  await expect(page.locator('.quiet')).toContainText('2 parked');
  await expect(page.locator('.node.parked')).toHaveCount(0);

  await page.click('.quiet');
  await expect(page.locator('.node.parked[data-key="K-6"] .nmeta')).toHaveText('spec');
  await expect(page.locator('.node.parked[data-key="K-3"] .nmeta')).toHaveText('work');
  await expect(page.locator('.node.parked[data-key="K-9"]')).toHaveCount(0);

  await page.locator('.node.parked[data-key="K-6"] .resume').click();
  await expect(card(page, 'K-6')).toBeVisible();
  await expect(page.locator('.quiet')).toContainText('1 parked');
  await page.locator('.node.parked[data-key="K-3"] button[title^="It is finished"]').click();
  await expect(page.locator('.quiet')).toContainText('0 parked');
  expect(readFileSync(path.join(c.projects, 'shop', '.work', 'K-3', 'task.md'), 'utf8')).toMatch(/phase: done[\s\S]*work · done · while parked/);
});
