import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { activeView, glanceButton, launch, openSpec, sessionCards, waitForText, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

const WORK_PROMPT = 'Work on K-1: build it from .work/K-1/spec.md.';

test('a new item offers /spec and nothing else; start runs it in the repo with the item and step (FLOW-1)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'spec' }] });
  const { page } = c;
  await openSpec(page, 'K-1');
  await expect(page.locator('.glance .next-actions button')).toHaveText(['start /spec', '✓ approve spec']);
  await glanceButton(page, 'start /spec').click();
  await expect.poll(() => activeView(page)).not.toBeNull();
  const tab = await activeView(page);
  await waitForText(page, tab, 'stub got: /spec K-1');
  const p = c.prompts()[0];
  expect(p).toMatchObject({ prompt: '/spec K-1', ticket: 'K-1', phase: 'spec' });
  expect(p.cwd.toLowerCase()).toBe(path.join(c.projects, 'shop').toLowerCase());
  await expect(sessionCards(page, 'K-1').locator('.lbl')).toHaveText('/spec K-1');
  await expect(page.locator('.stab .stab-name')).toHaveText('/spec K-1');
});

test('spec ok is one click and logged; start then opens a plain work prompt, no skill; a hand-off offers continue (FLOW-2)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'spec' }] });
  const { page } = c;
  const task = () => readFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'task.md'), 'utf8');

  await openSpec(page, 'K-1');
  await glanceButton(page, 'approve spec').click();
  await expect(page.locator('.ov-meta .ov-step')).toHaveText('work');
  expect(task()).toMatch(/phase: work/);
  expect(task()).toMatch(/- \d{4}-\d\d-\d\d \d\d:\d\d · spec · approved → work\n/);
  await expect(page.locator('.toast', { hasText: 'K-1: spec approved → work.' })).toHaveCount(1);
  await page.fill('.toast input.note', 'spec approved');
  await page.keyboard.press('Enter');
  await expect.poll(task).toMatch(/work · note · spec approved/);

  await glanceButton(page, 'start session').click();
  await expect.poll(() => activeView(page)).not.toBeNull();
  const tab = await activeView(page);
  await waitForText(page, tab, `stub got: ${WORK_PROMPT}`);
  expect(c.prompts()[0]).toMatchObject({ prompt: WORK_PROMPT, phase: 'work' });
  await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
  await page.keyboard.type('/handoff K-1');
  await page.keyboard.press('Enter');
  await expect.poll(() => existsSync(path.join(c.projects, 'shop', '.work', 'K-1', 'handoff.md'))).toBe(true);
  await page.keyboard.press('Control+C');
  await expect.poll(() => page.evaluate((t) => (window as any).__cockpit.state.tabs.get(t)?.exited, tab), { timeout: 20_000 }).toBe(true);
  // Closing a work session offers done, nothing else.
  await expect(page.locator('.toast', { hasText: 'K-1: done?' })).toHaveCount(1);

  await page.locator('.node.spec[data-key="K-1"]').hover();
  await page.locator('.node.spec[data-key="K-1"] .more').click();
  await page.click('.menu-pop button:has-text("Details and log")');
  await expect(page.locator('.steps li.closed .s-name')).toHaveText(WORK_PROMPT);
  await page.keyboard.press('Escape');

  await glanceButton(page, 'continue').click();
  await expect.poll(() => c.prompts().map((p) => p.prompt)).toContain('/continue K-1');
});

test('done needs only the spec; a session from the spec step closing does not ask about work (FLOW-3)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'spec' }] });
  const { page } = c;
  const task = () => readFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'task.md'), 'utf8');
  await openSpec(page, 'K-1');
  await glanceButton(page, 'start /spec').click();
  await expect.poll(() => activeView(page)).not.toBeNull();
  const tab = await activeView(page);
  await waitForText(page, tab, 'stub got: /spec K-1');
  // The spec moves on while the spec session is still open.
  await glanceButton(page, 'approve spec').click();
  await expect(page.locator('.ov-meta .ov-step')).toHaveText('work');
  await page.keyboard.press('Escape');

  await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
  await page.keyboard.press('Control+C');
  await expect.poll(() => page.evaluate((t) => (window as any).__cockpit.state.tabs.get(t)?.exited, tab), { timeout: 20_000 }).toBe(true);
  await page.waitForTimeout(1000);
  await expect(page.locator('.toast', { hasText: 'closed.' })).toHaveCount(0);

  // The folder holds no spec.md, testplan or anything else: done still works.
  await glanceButton(page, 'done').click();
  await expect(page.locator('.ov-meta .ov-step')).toHaveText('done');
  expect(task()).toMatch(/· work · done\n/);
  await expect(glanceButton(page, 'archive')).toHaveCount(1);
  await expect(page.locator('.node.spec[data-key="K-1"] .why')).toHaveText('done');
});
