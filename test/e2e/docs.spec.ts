import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { activeView, glanceButton, launch, openClaudeTab, openSpec, waitForText, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

const SPEC = '# Spec\n\n## Terminal\n\nFirst paragraph about tabs.\n\nSecond paragraph about closing.\n\n```ts\nconst answer = 42;\n```\n\n```mermaid\ngraph TD; A-->B\n```\n';
const tab = (page: Launched['page'], text: string) => page.locator('.doctab', { hasText: text });

test('docs render with code and Mermaid, and update when the file changes', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', docs: { 'spec.md': SPEC } }] });
  const { page } = c;
  await openSpec(page, 'K-1');
  // In the spec phase the spec opens first; the overview stays one tab away (COCKPIT-7).
  await expect(tab(page, 'spec')).toHaveClass(/active/);
  await expect(tab(page, 'Overview')).toBeVisible();
  const content = page.locator('.pane-content');
  await expect(content.locator('pre.code .hljs-keyword').first()).toHaveText('const');
  await expect(content.locator('pre.mermaid svg')).toHaveCount(1);
  writeFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'spec.md'), SPEC.replace('First paragraph', 'Edited paragraph'));
  await expect(content).toContainText('Edited paragraph about tabs.');
});

test('the editor shows the doc size, and no budget or warning for any doc (DROP-1)', async () => {
  const long = '# Spec\n\n' + Array.from({ length: 300 }, (_, i) => `- REQ-${i} the app does thing number ${i} for the user.`).join('\n') + '\n';
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', docs: { 'spec.md': SPEC } }] });
  const { page } = c;
  await openSpec(page, 'K-1');
  const size = page.locator('.pane-content .doc-size');
  await expect(size).toContainText('lines');
  await expect(size).not.toContainText('/ 2.5k');
  writeFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'spec.md'), long);
  await expect(size).toContainText('302 lines');
  await expect(size).not.toHaveClass(/over/);
  await expect(size).not.toContainText('budget');
});

test('once the spec is approved the overview comes up; artifacts open as tabs and close again (IDE-2)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', docs: { 'spec.md': SPEC, 'testplan.md': '# Test plan\n' } }] });
  const { page } = c;
  await openSpec(page, 'K-1');
  await expect(page.locator('.pane-content')).toContainText('First paragraph about tabs.');
  await glanceButton(page, 'approve spec').click();
  await expect(tab(page, 'Overview')).toHaveClass(/active/);
  await page.click('.ov-strip .doc-link:has-text("testplan")');
  await expect(tab(page, 'testplan')).toHaveClass(/active/);
  await expect(page.locator('.pane-content .path')).toContainText('testplan.md');
  await page.locator('[data-art="#changes"]').click();
  await expect(tab(page, 'Changes')).toHaveClass(/active/);
  await expect(page.locator('.doctab')).toHaveText([/Overview/, /spec/, /testplan/, /Changes/]);
  await tab(page, 'Changes').locator('.doctab-x').click();
  await expect(tab(page, 'testplan')).toHaveClass(/active/);
  await expect(page.locator('.doctab')).toHaveCount(3);
});

test('a session’s spec sits above it; a session without a spec gets the whole middle', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', docs: { 'spec.md': SPEC } }], setup: (_d, p) => mkdirSync(path.join(p, 'other')) });
  const { page } = c;
  await openSpec(page, 'K-1');
  await glanceButton(page, 'start /spec').click();
  await expect.poll(() => activeView(page)).not.toBeNull();
  await expect(page.locator('.center')).toHaveClass(/mode-item/);
  await expect(page.locator('.pane-content .path')).toContainText('spec.md');
  await expect(page.locator('#crumb .key')).toHaveText('K-1');

  await openClaudeTab(page, 'other');
  await expect(page.locator('.center')).toHaveClass(/mode-loose/);
  await expect(page.locator('.pane-host')).toBeHidden();
});

test('a doc a step writes opens by itself; comments collect and go to the session as one prompt', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'build', docs: { 'spec.md': SPEC } }] });
  const { page } = c;
  await openSpec(page, 'K-1');
  await glanceButton(page, 'start session').click();
  await expect.poll(() => activeView(page)).not.toBeNull();
  const t = await activeView(page);
  await waitForText(page, t, 'stub got:');
  await expect(tab(page, 'Overview')).toHaveClass(/active/);

  // The step writes a new doc: the editor shows it (I haven't touched it).
  await page.locator(`.term[data-tab="${t}"] .xterm`).click();
  await page.keyboard.type('/write K-1 testplan.md # Test plan\\n\\nCheck the export.');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pane-content .path')).toContainText('testplan.md');
  await expect(page.locator('.pane-content')).toContainText('Check the export.');

  // Read the spec once, then go back to the test plan.
  await page.locator('[data-art=".work/K-1/spec.md"]').click();
  await expect(page.locator('.pane-content')).toContainText('Second paragraph about closing.');
  await tab(page, 'testplan').click();

  // Changed while I read: no jump; the tab and the explorer mark it.
  await page.locator('.pane-content').click();
  writeFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'spec.md'), SPEC.replace('Second paragraph', 'Changed paragraph'));
  await page.waitForTimeout(800);
  await expect(page.locator('.pane-content .path')).toContainText('testplan.md');
  await expect(tab(page, 'spec').locator('.chg')).toHaveCount(1);
  await expect(page.locator('[data-art=".work/K-1/spec.md"] .nmeta.new')).toHaveCount(1);

  // Open it: the changed block is highlighted.
  await tab(page, 'spec').click();
  await expect(page.locator('.markdown .changed')).toHaveText('Changed paragraph about closing.');

  const select = async (text: string) => {
    await page.evaluate((x) => {
      const p = [...document.querySelectorAll('.pane-content .markdown p')].find((e) => e.textContent?.includes(x))!;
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
