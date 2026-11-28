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
  // On its own (no session) the pane starts with the overview; the spec is one click away.
  await expect(page.locator('.pane-overview.active')).toHaveCount(1);
  await page.click('.doc-chip:has-text("spec")');
  const content = page.locator('.pane-content');
  await expect(content.locator('pre.code .hljs-keyword').first()).toHaveText('const');
  await expect(content.locator('pre.mermaid svg')).toHaveCount(1);
  writeFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'spec.md'), SPEC.replace('First paragraph', 'Edited paragraph'));
  await expect(content).toContainText('Edited paragraph about tabs.');
});

test('a session’s work item docs sit next to it; an ad-hoc session has no docs pane', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', docs: { 'spec.md': SPEC } }], setup: (_d, p) => mkdirSync(path.join(p, 'other')) });
  const { page } = c;
  await card(page, 'K-1').locator('button:has-text("start")').click();
  await expect.poll(() => activeView(page)).not.toBe('board');
  await expect(page.locator('#work-view')).not.toHaveClass(/no-pane/);
  await expect(page.locator('.doc-chip.active')).toHaveText('spec');
  await expect(page.locator('.pane-title')).toContainText('K-1');

  await openClaudeTab(page, 'other');
  await expect(page.locator('#work-view')).toHaveClass(/no-pane/);
});

test('a doc a step writes opens by itself; comments collect and go to the session as one prompt', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', docs: { 'spec.md': SPEC } }] });
  const { page } = c;
  await card(page, 'K-1').locator('button:has-text("start")').click();
  const tab = await activeView(page);
  await waitForText(page, tab, 'stub got: /spec K-1');
  await expect(page.locator('.doc-chip.active')).toHaveText('spec');

  // The step writes a new doc: the pane shows it (I haven't touched the pane).
  await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
  await page.keyboard.type('/write K-1 testplan.md # Test plan\\n\\nCheck the export.');
  await page.keyboard.press('Enter');
  await expect(page.locator('.doc-chip.active')).toHaveText('testplan');
  await expect(page.locator('.pane-content')).toContainText('Check the export.');

  // Changed while I read: only the mark, no jump.
  await page.locator('.pane-content').click();
  writeFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'spec.md'), SPEC.replace('Second paragraph', 'Changed paragraph'));
  await expect(page.locator('.doc-chip.changed', { hasText: 'spec' })).toHaveCount(1);
  await expect(page.locator('.doc-chip.active')).toHaveText('testplan');

  // Open it: the changed block is highlighted.
  await page.click('.doc-chip:has-text("spec")');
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
