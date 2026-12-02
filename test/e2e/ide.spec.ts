import { expect, test, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { launch, waitForText, type Launched } from './app';

/**
 * IDE-1..8: Marrow as an IDE for specs. The explorer sorts by what needs me (Input; working and
 * parked on one quiet line), a spec unfolds into its artifacts and sessions, artifacts open as
 * tabs, sessions sit in a tool window below, a session without a spec gets the whole middle.
 * MARROW_SHOTS=<folder> saves a screenshot at each step, for a look at the real thing.
 */
let c: Launched;
test.afterEach(async () => c?.close());

const shot = async (page: Page, name: string) => {
  if (process.env.MARROW_SHOTS) await page.screenshot({ path: path.join(process.env.MARROW_SHOTS, `${name}.png`) });
};
const spec = (page: Page, key: string) => page.locator(`.node.spec[data-key="${key}"]`);
const lane = (page: Page) => page.locator('.lanehead.l-input .lane-count');

test('the explorer is the board: Input, the quiet line, a spec with its artifacts and sessions (IDE-1, IDE-2)', async () => {
  c = await launch({
    items: [
      { key: 'SHOP-1', repo: 'shop', title: 'Tax per line at checkout', phase: 'spec', docs: { 'spec.md': '# Spec: Tax per line\n\n## In short\n- Each line shows its tax.\n\n## Requirements\n- **TAX-1** Each line shows its tax. Done when: the cart lists it.\n' } },
      { key: 'SHOP-2', repo: 'shop', title: 'Export orders as CSV', phase: 'work', docs: { 'spec.md': '# Spec: Export\n\n## In short\n- A CSV button.\n', 'debrief.md': '# Debrief\n\nThe export streams rows; nothing else changed.\n' } },
      { key: 'SHOP-3', repo: 'shop', title: 'Old refactor', phase: 'work', archived: true },
    ],
    env: { MARROW_SHOTS: process.env.MARROW_SHOTS ?? '' },
  });
  const { page } = c;
  await page.setViewportSize({ width: 1500, height: 950 });

  // Nothing runs, so both open specs wait for me; the archived one is parked on the quiet line.
  await expect(lane(page)).toHaveText('2');
  await expect(spec(page, 'SHOP-1').locator('.why')).toHaveCount(0);
  await expect(page.locator('.quiet')).toContainText('0 working');
  await expect(page.locator('.quiet')).toContainText('1 parked');
  await expect(page.locator('.center')).toHaveClass(/mode-empty/);
  await shot(page, '01-start');

  // A spec opens in the middle: the glance, its Overview tab; the tree shows its artifacts.
  await spec(page, 'SHOP-2').click();
  await expect(page.locator('.center')).toHaveClass(/mode-item/);
  await expect(page.locator('#crumb .key')).toHaveText('SHOP-2');
  await expect(page.locator('.glance .ov-headline')).toBeVisible();
  await expect(page.locator('.doctab.active')).toHaveText(/Overview/);
  const arts = page.locator('.branch.open [data-art] .lbl');
  await expect(arts).toHaveCount(4);
  expect((await arts.allTextContents()).sort()).toEqual(['changes', 'debrief', 'overview', 'spec']);
  await page.locator('[data-art=".work/SHOP-2/debrief.md"]').click();
  await expect(page.locator('.doctab.active')).toHaveText(/debrief/);
  await expect(page.locator('.pane-content .markdown')).toContainText('The export streams rows');
  await expect(page.locator('.doctab')).toHaveCount(2);
  await shot(page, '02-spec-artifact');

  // Sessions belong to the spec: + starts one in the tool window below; nothing started before.
  await expect(page.locator('.center')).toHaveClass(/no-term/);
  await page.click('.stab-add');
  await expect(page.locator('.stab')).toHaveCount(1);
  const tab = await page.evaluate(() => (window as any).__cockpit.state.view as string);
  await waitForText(page, tab, 'stub claude');
  await expect(page.locator('.branch.open .node.session')).toHaveCount(1);

  // It asks something: SHOP-2 says so in Input, first in line.
  await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
  await page.keyboard.type('/ask');
  await page.keyboard.press('Enter');
  await expect(spec(page, 'SHOP-2').locator('.why')).toHaveText('asks');
  await expect(page.locator('.tree-body > .branch').first().locator('.node.spec')).toHaveAttribute('data-key', 'SHOP-2');
  await expect(lane(page)).toHaveText('2');
  await shot(page, '03-session-asks');

  // A session without a spec is a row of its own and gets the whole middle.
  await page.click('#new-claude');
  await page.fill('.picker input[type=text]', 'shop');
  await page.click('.picker button.primary');
  await expect(page.locator('.node.loose')).toHaveCount(1);
  await expect(page.locator('.center')).toHaveClass(/mode-loose/);
  await expect(page.locator('.glance')).toContainText('session without a spec');
  await shot(page, '04-loose-session');

  // The quiet line opens to Working and Parked; Resume brings a parked spec back with a session.
  await page.click('.quiet');
  const parked = page.locator('.node.parked[data-key="SHOP-3"]');
  await expect(parked).toBeVisible();
  await shot(page, '05-quiet-line');
  await parked.locator('.resume').click();
  await expect(parked).toHaveCount(0);
  await expect(page.locator('#crumb .key')).toHaveText('SHOP-3');
  await expect.poll(() => c.prompts().map((p) => p.prompt).join('\n')).toContain('Pick up SHOP-3');
});

test('a new spec in a folder that does not exist yet: Marrow makes it a repo; Create starts nothing (IDE-4)', async () => {
  c = await launch({});
  const { page } = c;
  await page.click('#new-spec');
  await page.fill('.intake-text', 'Add an RSS feed so posts can be followed.');
  await page.fill('.intake input[placeholder^="Folder"]', 'blog-rss');
  await page.locator('.pick-list li.fresh').click();
  await expect(page.locator('.intake .preview')).toContainText('git init');
  await shot(page, '06-new-spec');
  await page.click('.intake button:text-is("Create")');
  await expect(page.locator('.node.spec')).toHaveCount(1);
  expect(existsSync(path.join(c.projects, 'blog-rss', '.git'))).toBe(true);
  expect(existsSync(path.join(c.projects, 'blog-rss', '.work'))).toBe(true);
  expect(c.prompts()).toHaveLength(0);
  await expect(page.locator('.center')).toHaveClass(/mode-item/);
});

test('search everywhere opens a spec’s doc; the bell sets a reminder; usage is two bars until opened (IDE-6, IDE-7, IDE-8)', async () => {
  c = await launch({
    items: [{ key: 'K-1', repo: 'shop', title: 'Export orders', phase: 'work', docs: { 'spec.md': '# Spec\n\n## In short\n- export\n', 'notes.md': '# Notes\n\nCSV first, Excel later.\n' } }],
  });
  const { page } = c;
  await page.keyboard.press('Control+k');
  await page.fill('.palette-q', 'notes');
  await expect(page.locator('.palette-list li.sel')).toContainText('notes.md');
  await page.keyboard.press('Enter');
  await expect(page.locator('.doctab.active')).toHaveText(/notes/);
  await expect(page.locator('.pane-content .markdown')).toContainText('CSV first');

  await spec(page, 'K-1').hover();
  await spec(page, 'K-1').hover();
  await spec(page, 'K-1').locator('.bell').click();
  await expect(page.locator('.bell-pop')).toBeVisible();
  await shot(page, '07-bell');
  await page.locator('.bell-pop button[data-when="idle10"]').click();
  await expect(spec(page, 'K-1').locator('.bell.on')).toHaveText('waited 10m');

  await expect(page.locator('.usage-panel .u-row')).toHaveCount(2);
  await expect(page.locator('.usage-panel .u-more')).toHaveCount(0);
  await page.click('.usage-panel');
  await expect(page.locator('.usage-panel .u-more')).toHaveCount(1);
});

test('a session row in the explorer closes with its ✕, beside the bell; a running one asks first', async () => {
  c = await launch({
    items: [{ key: 'K-2', repo: 'shop', title: 'Export orders', phase: 'work', docs: { 'spec.md': '# Spec\n' } }],
    env: { MARROW_SHOTS: process.env.MARROW_SHOTS ?? '' },
  });
  const { page } = c;
  await page.setViewportSize({ width: 1500, height: 950 });

  // Without a spec.
  await page.click('#new-claude');
  await page.fill('.picker input[type=text]', 'shop');
  await page.click('.picker button.primary');
  const loose = page.locator('.node.loose');
  await expect(loose).toHaveCount(1);
  await loose.hover();
  await expect(loose.locator('.bell')).toBeVisible();
  await expect(loose.locator('.row-x')).toBeVisible();
  await shot(page, '09-row-close');
  await loose.locator('.row-x').click();
  const ok = page.locator('.confirm button.primary');
  if (await ok.isVisible().catch(() => false)) await ok.click();
  await expect(loose).toHaveCount(0);

  // Part of a spec.
  await spec(page, 'K-2').click();
  await page.click('.stab-add');
  const row = page.locator('.branch.open .node.session');
  await expect(row).toHaveCount(1);
  await row.hover();
  await row.locator('.row-x').click();
  await page.locator('.confirm button:text-is("Cancel")').click().catch(() => {});
  await expect(row).toHaveCount(1);
  await row.hover();
  await row.locator('.row-x').click();
  if (await ok.isVisible().catch(() => false)) await ok.click();
  await expect(row).toHaveCount(0);
});
