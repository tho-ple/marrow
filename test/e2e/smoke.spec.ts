import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { activeView, card, glanceButton, launch, openSpec, waitForText, type Launched } from './app';

/**
 * The smoke test: CI runs it on every push, `npm run test:smoke` locally. One pass through what
 * must never break: the app starts, a spec shows and follows its file, the spec is approved, and
 * a session starts with its prompt. Nothing here depends on window size, so it holds on CI's
 * small screen. Everything else runs in the full suite (`npm run test:e2e`, before every push).
 */
let c: Launched;
test.afterEach(async () => c?.close());

const SPEC = '# Spec\n\n## Export\n\n- **EXP-1** Orders export as CSV.\n\n```ts\nconst answer = 42;\n```\n';

test('starts, shows a spec that follows its file, approves it and starts a session', { tag: '@smoke' }, async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', title: 'Export orders', phase: 'spec', docs: { 'spec.md': SPEC } }] });
  const { page } = c;

  await expect(card(page, 'K-1')).toHaveCount(1);
  await openSpec(page, 'K-1');
  const content = page.locator('.pane-content');
  await expect(content).toContainText('Orders export as CSV.');
  await expect(content.locator('pre.code .hljs-keyword').first()).toHaveText('const');
  writeFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'spec.md'), SPEC.replace('as CSV', 'as CSV and JSON'));
  await expect(content).toContainText('Orders export as CSV and JSON.');

  await glanceButton(page, 'approve spec').click();
  await expect(page.locator('.ov-meta .ov-step')).toHaveText('work');

  await glanceButton(page, 'start session').click();
  await expect.poll(() => activeView(page)).not.toBeNull();
  const tab = await activeView(page);
  await waitForText(page, tab, 'stub got: Work on K-1: build it from .work/K-1/spec.md.');
  expect(c.prompts()[0]).toMatchObject({ ticket: 'K-1', phase: 'work' });
});
