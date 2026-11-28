import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { activeView, card, launch, waitForText, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

test('Start runs the phase skill in the repo with the work item and phase, and the card shows the session', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'testplan' }] });
  const { page } = c;
  await card(page, 'K-1').locator('button:has-text("start")').click();
  const tab = await activeView(page);
  await waitForText(page, tab, 'stub got: /testplan K-1');
  const p = c.prompts()[0];
  expect(p).toMatchObject({ prompt: '/testplan K-1', ticket: 'K-1', phase: 'testplan' });
  expect(p.cwd.toLowerCase()).toBe(path.join(c.projects, 'shop').toLowerCase());
  await page.click('.tab.board-tab');
  await expect(card(page, 'K-1').locator('.session .s-name')).toHaveText('/testplan K-1');
});

test('phase done is one click and logged; a written hand-off offers continue', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'spec' }] });
  const { page } = c;
  const task = () => readFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'task.md'), 'utf8');

  await card(page, 'K-1').locator('button:has-text("phase done")').click();
  await expect(card(page, 'K-1').locator('.phase')).toHaveText('testplan');
  expect(task()).toMatch(/phase: testplan/);
  expect(task()).toMatch(/- \d{4}-\d\d-\d\d \d\d:\d\d · spec · done → testplan\n/);
  await page.fill('.toast input.note', 'spec approved');
  await page.keyboard.press('Enter');
  await expect.poll(task).toMatch(/testplan · note · spec approved/);

  await card(page, 'K-1').locator('button:has-text("start")').click();
  const tab = await activeView(page);
  await waitForText(page, tab, 'stub got: /testplan K-1');
  await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
  await page.keyboard.type('/handoff K-1');
  await page.keyboard.press('Enter');
  await expect.poll(() => existsSync(path.join(c.projects, 'shop', '.work', 'K-1', 'handoff.md'))).toBe(true);
  await page.keyboard.press('Control+C');
  await expect.poll(() => page.evaluate((t) => (window as any).__cockpit.state.tabs.get(t)?.exited, tab), { timeout: 20_000 }).toBe(true);
  await page.click('.tab.board-tab');
  await expect(card(page, 'K-1').locator('.session')).toHaveCount(0, { timeout: 10_000 });
  // closing the step offers "phase done too?"
  await expect(page.locator('.toast', { hasText: 'testplan done too?' })).toHaveCount(1);

  await page.locator('.card[data-key="K-1"] button[title="Details: steps, log, phases"]').click();
  await expect(page.locator('.steps li.closed .s-name')).toHaveText('/testplan K-1');
  await page.keyboard.press('Escape');

  await card(page, 'K-1').locator('button:has-text("continue")').click();
  await expect.poll(() => c.prompts().map((p) => p.prompt)).toContain('/continue K-1');
});

test('FLOW-5: a step from an earlier phase closing does not ask whether the current phase is done', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'testplan' }] });
  const { page } = c;
  await card(page, 'K-1').locator('button:has-text("start")').click();
  const tab = await activeView(page);
  await waitForText(page, tab, 'stub got: /testplan K-1');
  await page.click('.tab.board-tab');
  // the card moves on while the testplan step is still open
  await card(page, 'K-1').locator('button:has-text("phase done")').click();
  await expect(card(page, 'K-1').locator('.phase')).toHaveText('slice');
  await expect(page.locator('.toast', { hasText: 'K-1: testplan done → slice.' })).toHaveCount(1);
  await page.keyboard.press('Escape');

  await page.click(`.tab[data-tab="${tab}"]`);
  await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
  await page.keyboard.press('Control+C');
  await expect.poll(() => page.evaluate((t) => (window as any).__cockpit.state.tabs.get(t)?.exited, tab), { timeout: 20_000 }).toBe(true);
  await expect(card(page, 'K-1').locator('.session')).toHaveCount(0, { timeout: 10_000 });
  await page.waitForTimeout(1000);
  await expect(page.locator('.toast', { hasText: 'done too?' })).toHaveCount(0);
});
