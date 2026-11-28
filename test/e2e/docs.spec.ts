import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { activeView, card, launch, openClaudeTab, waitForText, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

const SPEC = '# Spec\n\n## Terminal\n\nFirst paragraph about tabs.\n\nSecond paragraph about closing.\n\n```ts\nconst answer = 42;\n```\n\n```mermaid\ngraph TD; A-->B\n```\n';

test('docs render with code and Mermaid, and update when the file changes', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', docs: { 'spec.md': SPEC } }] });
  const { page } = c;
  await card(page, 'K-1').locator('button[title="Docs"]').click();
  // In the spec phase the pane is the spec and nothing else: no overview, no diff.
  await expect(page.locator('.pane-spec')).toBeVisible();
  await expect(page.locator('.pane-overview')).toBeHidden();
  await expect(page.locator('.pane-diff')).toBeHidden();
  const content = page.locator('.pane-content');
  await expect(content.locator('pre.code .hljs-keyword').first()).toHaveText('const');
  await expect(content.locator('pre.mermaid svg')).toHaveCount(1);
  writeFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'spec.md'), SPEC.replace('First paragraph', 'Edited paragraph'));
  await expect(content).toContainText('Edited paragraph about tabs.');
});

test('the pane shows the doc size, and warns when spec.md grows past its budget', async () => {
  const long = '# Spec\n\n' + Array.from({ length: 300 }, (_, i) => `- REQ-${i} the app does thing number ${i} for the user.`).join('\n') + '\n';
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', docs: { 'spec.md': SPEC } }] });
  const { page } = c;
  await card(page, 'K-1').locator('button[title="Docs"]').click();
  const size = page.locator('.pane-content .doc-size');
  await expect(size).toContainText('lines');
  await expect(size).toContainText('/ 2.5k tokens');
  await expect(size).not.toHaveClass(/over/);
  writeFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'spec.md'), long);
  await expect(size).toHaveClass(/over/);
  await expect(size).toContainText('302 lines');
  await expect(size).toContainText('over budget');
});

test('once the spec is done the pane switches to the overview, with Overview and Changes as its only tabs', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', docs: { 'spec.md': SPEC, 'testplan.md': '# Test plan\n' } }] });
  const { page } = c;
  await card(page, 'K-1').locator('button[title="Docs"]').click();
  await expect(page.locator('.pane-content')).toContainText('First paragraph about tabs.');
  await page.click('.pane-spec-done');
  await expect(page.locator('.pane-overview.active')).toBeVisible();
  await expect(page.locator('.pane-diff')).toHaveText('Changes');
  await expect(page.locator('.pane-spec')).toBeHidden();
  await expect(page.locator('.pane-head button:not(.hidden)')).toHaveCount(2);
  // Docs open from the overview, and lead back to it.
  await page.click('.ov-docs .doc-link:has-text("testplan")');
  await expect(page.locator('.pane-content .path')).toContainText('testplan.md');
  await page.click('.pane-content a.back');
  await expect(page.locator('.pane-overview.active')).toBeVisible();
});

test('a session’s work item docs sit next to it; an ad-hoc session has no docs pane', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', docs: { 'spec.md': SPEC } }], setup: (_d, p) => mkdirSync(path.join(p, 'other')) });
  const { page } = c;
  await card(page, 'K-1').locator('button:has-text("start")').click();
  await expect.poll(() => activeView(page)).not.toBe('board');
  await expect(page.locator('#work-view')).not.toHaveClass(/no-pane/);
  await expect(page.locator('.pane-content .path')).toContainText('spec.md');
  await expect(page.locator('.pane-title')).toContainText('K-1');

  await openClaudeTab(page, 'other');
  await expect(page.locator('#work-view')).toHaveClass(/no-pane/);
});

test('a doc a step writes opens by itself; comments collect and go to the session as one prompt', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'build', docs: { 'spec.md': SPEC } }] });
  const { page } = c;
  await card(page, 'K-1').locator('button:has-text("start")').click();
  const tab = await activeView(page);
  await waitForText(page, tab, 'stub got:');
  await expect(page.locator('.pane-overview.active')).toBeVisible();

  // The step writes a new doc: the pane shows it (I haven't touched the pane).
  await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
  await page.keyboard.type('/write K-1 testplan.md # Test plan\\n\\nCheck the export.');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pane-content .path')).toContainText('testplan.md');
  await expect(page.locator('.pane-content')).toContainText('Check the export.');

  // Read the spec once (from the overview), then go back to the test plan.
  await page.click('.pane-content a.back');
  await page.click('.ov-docs .doc-link:has-text("spec")');
  await expect(page.locator('.pane-content')).toContainText('Second paragraph about closing.');
  await page.click('.pane-content a.back');
  await page.click('.ov-docs .doc-link:has-text("testplan")');

  // Changed while I read: no jump; the overview marks it.
  await page.locator('.pane-content').click();
  writeFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'spec.md'), SPEC.replace('Second paragraph', 'Changed paragraph'));
  await page.waitForTimeout(800);
  await expect(page.locator('.pane-content .path')).toContainText('testplan.md');
  await page.click('.pane-content a.back');
  await expect(page.locator('.ov-docs .doc-link.changed', { hasText: 'spec' })).toHaveCount(1);

  // Open it: the changed block is highlighted.
  await page.click('.ov-docs .doc-link:has-text("spec")');
  await expect(page.locator('.markdown .changed')).toHaveText('Changed paragraph about closing.');

  const select = async (text: string) => {
    await page.evaluate((t) => {
      const p = [...document.querySelectorAll('.pane-content .markdown p')].find((x) => x.textContent?.includes(t))!;
      const r = document.createRange();
      r.selectNodeContents(p);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
      p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    }, text);
    await page.click('.sel-btn');
  };
  await select('First paragraph');
  await page.fill('.pane-pop textarea', 'Does this cover shell tabs?');
  await page.click('.pane-pop button:has-text("Add comment")');
  await select('Changed paragraph');
  await page.fill('.pane-pop textarea', 'Ask before closing.');
  await page.click('.pane-pop button:has-text("Add comment")');
  await expect(page.locator('.tray-list li')).toHaveCount(2);

  await page.click('.tray-head button:has-text("Send")');
  await expect.poll(() => c.prompts().filter((p) => p.prompt.startsWith('My 2 comments')).length).toBe(1);
  const sent = c.prompts().find((p) => p.prompt.startsWith('My 2 comments'))!.prompt;
  expect(sent).toContain('spec.md › Terminal');
  expect(sent).toContain('> First paragraph about tabs.');
  expect(sent).toContain('Does this cover shell tabs?');
  expect(sent).toContain('Ask before closing.');
  await expect(page.locator('.tray-list li')).toHaveCount(0);
});
