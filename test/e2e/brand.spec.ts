import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { glanceButton, launch, openClaudeTab, openSpec, ROOT, type Launched } from './app';

// COCKPIT-5: the Marrow brand kit (assets/brand) applied to the app.

let c: Launched;
test.afterEach(async () => c?.close());

const kitTheme = JSON.parse(readFileSync(path.join(ROOT, 'assets', 'brand', 'xterm-theme.json'), 'utf8'));
const TERRACOTTA = 'rgb(200, 90, 50)';
const BONE = 'rgb(244, 237, 228)';
const MUTED = 'rgb(158, 145, 137)';
const CANVAS = 'rgb(20, 16, 17)';
const BORDER = 'rgb(58, 45, 48)';
const ELEVATED = 'rgb(40, 32, 34)';
const BURGUNDY = 'rgb(92, 26, 36)';

const SPEC = '# Spec\n\n## In short\n\n- The app is called Marrow.\n\n## What it does\n\nSome text with `inline code`.\n';

// Found and read in one step: a redraw in between would leave a detached node without any style.
const style = async (page: Page, sel: string, pseudo?: string) => {
  await page.locator(sel).first().waitFor({ state: 'attached' });
  return page.evaluate(([q, p]) => {
    const el = document.querySelector(q!)!;
    const s = getComputedStyle(el, p ?? null);
    return {
      color: s.color, background: s.backgroundColor, font: s.fontFamily, size: s.fontSize, weight: s.fontWeight, transform: s.textTransform,
      spacing: s.letterSpacing, lineHeight: s.lineHeight, radius: s.borderTopLeftRadius, borderBottom: `${s.borderBottomWidth} ${s.borderBottomColor}`,
      border: `${s.borderTopWidth} ${s.borderTopColor}`, region: s.getPropertyValue('-webkit-app-region') || s.getPropertyValue('app-region'),
    };
  }, [sel, pseudo ?? null] as const);
};

/** Every colour any element on screen uses that reads as blue (COLOR-2: none). Code highlighting is out of scope. */
const blues = (page: Page) =>
  page.evaluate(() => {
    const found = new Set<string>();
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      if (!el.offsetParent || el.closest('pre, .xterm-rows, .xterm-helpers')) continue;
      const s = getComputedStyle(el);
      for (const v of [s.color, s.backgroundColor, s.borderTopColor, s.borderBottomColor, s.outlineColor]) {
        const m = v.match(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/);
        if (!m || m[4] === '0') continue;
        const [r, g, b] = [+m[1], +m[2], +m[3]];
        if (b > r + 30 && b > g + 10) found.add(`${el.className || el.tagName}: ${v}`);
      }
    }
    return [...found];
  });

test('the app is called Marrow, with the logo mark left of the name (NAME-1, NAME-2)', async () => {
  c = await launch();
  const { page, app } = c;
  await expect(page).toHaveTitle('Marrow');
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())).toBe('Marrow');
  const brand = page.locator('.bar .brand');
  await expect(brand).toHaveText('Marrow');
  const mark = brand.locator('img.brand-mark');
  const box = (await mark.boundingBox())!;
  expect([box.width, box.height]).toEqual([18, 18]);
  expect(await mark.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  await expect(page.locator('body')).not.toContainText('Cockpit');
  await page.screenshot({ path: test.info().outputPath('board.png') });
});

test('surfaces, tabs and buttons follow the kit and nothing is blue (COLOR-1..3, CHROME-3..5)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': SPEC } }] });
  const { page } = c;
  expect(await blues(page)).toEqual([]);
  const bar = await style(page, '.bar');
  expect([bar.background, bar.borderBottom]).toEqual([CANVAS, `1px ${BORDER}`]);
  // CHROME-3: artifact tabs are muted; the active one is bone with a 2px terracotta underline.
  await openSpec(page, 'K-1');
  await page.locator('[data-art="#changes"]').click();
  await page.locator('[data-art="#overview"]').click();
  await expect(page.locator('.doctab.k-overview.active')).toBeVisible();
  const paneTab = await style(page, '.doctab.k-overview.active');
  expect([paneTab.color, paneTab.borderBottom]).toEqual([BONE, `2px ${TERRACOTTA}`]);
  expect((await style(page, '.doctab.k-changes')).color).toBe(MUTED);
  expect(await blues(page)).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('work.png') });

  // CHROME-4/5: primary and secondary buttons in a dialog, modal corners
  await page.click('#new-spec');
  await expect(page.locator('.modal')).toBeVisible();
  const primary = await style(page, '.modal button.primary');
  expect([primary.background, primary.color, primary.radius]).toEqual([TERRACOTTA, BONE, '4px']);
  const secondary = await style(page, '.modal .actions button:not(.primary)');
  expect([secondary.background, secondary.border, secondary.radius]).toEqual([ELEVATED, `1px ${BURGUNDY}`, '4px']);
  expect((await style(page, '.modal')).radius).toBe('12px');
  expect(await blues(page)).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('dialog.png') });
});

test('status dots use the kit’s semantic colours (COLOR-3)', async () => {
  c = await launch();
  const colours = await c.page.evaluate(() =>
    ['s-needs-input', 's-working', 's-ready', 's-ended'].map((k) => {
      const d = document.createElement('span');
      d.className = `dot ${k}`;
      document.body.append(d);
      const bg = getComputedStyle(d).backgroundColor;
      d.remove();
      return bg;
    }),
  );
  expect(colours).toEqual(['rgb(209, 73, 73)', 'rgb(217, 155, 67)', 'rgb(107, 158, 120)', MUTED]);
});

test('terminals use the kit’s xterm theme and JetBrains Mono 13px/1.45 (TERM-1, TERM-2, TYPE-1)', async () => {
  c = await launch({ setup: (_d, p) => mkdirSync(path.join(p, 'shop')) });
  const { page } = c;
  const tab = await openClaudeTab(page, 'shop');
  await page.waitForFunction((t) => (window as any).__cockpit.termOptions(t).fontFamily.includes('JetBrains Mono'), tab);
  const o = await page.evaluate((t) => (window as any).__cockpit.termOptions(t), tab);
  expect(o.theme).toEqual(kitTheme);
  expect([o.fontSize, o.lineHeight]).toEqual([13, 1.45]);
  // The bundled fonts are there without any installed copy or network request.
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/['"]/g, ''));
  });
  expect(fonts).toEqual(expect.arrayContaining(['Inter', 'JetBrains Mono']));
  expect((await style(page, 'body')).font).toMatch(/^Inter/);

  // CHROME-2: the focused pane has the terracotta top edge.
  await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
  expect((await style(page, '.terms', '::before')).background).toBe(TERRACOTTA);
  await page.screenshot({ path: test.info().outputPath('terminal.png') });
});

test('pane headers and spec body type, and the focus edge moves between panes (TYPE-2, CHROME-2)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', docs: { 'spec.md': SPEC } }] });
  const { page } = c;
  await openSpec(page, 'K-1');
  await glanceButton(page, 'start /spec').click();
  await expect(page.locator('.pane-content')).toContainText('The app is called Marrow');
  await expect(page.locator('.stab')).toHaveCount(1);
  const head = await style(page, '.tool-title');
  expect([head.size, head.weight, head.transform, head.spacing, head.color]).toEqual(['12px', '600', 'none', 'normal', MUTED]);
  const body = await style(page, '.pane-content');
  expect([body.size, body.lineHeight, body.color]).toEqual(['14px', '22.4px', BONE]);

  await page.locator('.pane-content').click();
  expect((await style(page, '.pane', '::before')).background).toBe(TERRACOTTA);
  expect((await style(page, '.terms', '::before')).background).toBe('rgba(0, 0, 0, 0)');
  await page.locator('.terms .term:not(.hidden) .xterm').click();
  expect((await style(page, '.terms', '::before')).background).toBe(TERRACOTTA);
  expect((await style(page, '.pane', '::before')).background).toBe('rgba(0, 0, 0, 0)');
});

test('the top bar is the title bar: it drags the window, its buttons still click (CHROME-1)', async () => {
  c = await launch();
  const { page } = c;
  expect((await style(page, '.bar')).region).toBe('drag');
  expect((await style(page, '#search')).region).toBe('no-drag');
  expect(await page.evaluate(() => (navigator as any).windowControlsOverlay?.visible)).toBe(true);
  await page.click('#open-settings');
  await expect(page.locator('.modal')).toBeVisible();
});
