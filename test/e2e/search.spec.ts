import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());
const tabs = (page: Page) => page.evaluate(() => (window as any).__cockpit.state.order.length as number);

const LONG = `# Design\n\n${Array.from({ length: 80 }, (_, i) => `Paragraph ${i}.\n`).join('\n')}\nThe pelican strategy is chosen.\n`;

test('Ctrl+K finds text inside artifacts and opens it there; what was said in a session shows before anything starts (FIND-1)', async () => {
  c = await launch({
    items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n', 'design.md': LONG } }, { key: 'K-2', repo: 'tools', phase: 'work', docs: { 'spec.md': '# Spec\n' } }],
    env: { COCKPIT_CHAT_STUB: '1' },
    setup: (data) => {
      mkdirSync(path.join(data, 'sessions', 'closed'), { recursive: true });
      const s = { id: 'sess-1', status: 'ended', cwd: data, transcript: null, tab: null, ticket: 'K-2', phase: 'work', firstPrompt: 'Plan the birds', lastEvent: 'SessionEnd', message: null, startedAt: '2026-11-30T10:00:00Z', updatedAt: '2026-11-30T10:00:00Z', endedAt: '2026-11-30T10:00:00Z' };
      writeFileSync(path.join(data, 'sessions', 'closed', 'sess-1.json'), JSON.stringify(s));
      const dir = path.join(data, 'claude-projects', 'p');
      mkdirSync(dir, { recursive: true });
      const said = [{ type: 'user', message: { content: 'Should we use a pelican here?' } }, { type: 'user', message: { content: [{ type: 'tool_result', content: 'flamingo' }] } }];
      writeFileSync(path.join(dir, 'sess-1.jsonl'), said.map((x) => JSON.stringify(x)).join('\n') + '\n');
      // A session Marrow doesn't know is none of its business.
      writeFileSync(path.join(dir, 'other.jsonl'), JSON.stringify({ type: 'user', message: { content: 'ostrich' } }) + '\n');
    },
  });
  const { page } = c;
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.keyboard.press('Control+k');
  await page.fill('.palette-q', 'pelican');
  await expect(page.locator('.palette-list .has-snip')).toHaveCount(2);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'q2-search.png') });
  await page.locator('.palette-list .has-snip', { hasText: 'design.md' }).click();
  await expect(page.locator('#crumb .key')).toHaveText('K-1');
  await expect(page.locator('.pane-content')).toContainText('The pelican strategy');
  await expect(page.locator('.pane-content p', { hasText: 'pelican strategy' })).toBeInViewport();

  await page.keyboard.press('Control+k');
  await page.fill('.palette-q', 'pelican');
  await page.locator('.palette-list .has-snip', { hasText: 'Plan the birds' }).click();
  await expect(page.locator('.said li')).toContainText('Should we use a pelican here?');
  expect(await tabs(page)).toBe(0);
  await page.locator('.said button', { hasText: 'Close' }).click();

  for (const [q, n] of [['flamingo', 0], ['ostrich', 0], ['zzqqy', 0]] as const) {
    await page.keyboard.press('Control+k');
    await page.fill('.palette-q', q);
    await expect(page.locator('.palette-list')).toContainText('Nothing found.');
    expect(await page.locator('.palette-list .has-snip').count()).toBe(n);
    await page.keyboard.press('Escape');
  }
});

test('a hit opens at its line, however slowly the work item loads (FIND-1)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n', 'design.md': LONG } }], env: { COCKPIT_CHAT_STUB: '1' } });
  const { page } = c;
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.keyboard.press('Control+k');
  await page.fill('.palette-q', 'pelican');
  const hit = page.locator('.palette-list .has-snip', { hasText: 'design.md' });
  await expect(hit).toBeVisible();
  // Every other load of the item is late, so what was asked first answers last.
  await c.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...a: unknown[]) => Promise<unknown>>;
    const real = handlers.get('paneDocs')!;
    let n = 0;
    handlers.set('paneDocs', async (...a) => {
      const late = n++ % 2 === 1;
      const r = await real(...a);
      if (late) await new Promise((done) => setTimeout(done, 400));
      return r;
    });
  });
  await hit.click();
  await expect(page.locator('.pane-content')).toContainText('The pelican strategy');
  // Long enough for the late ones to have had their say.
  await page.waitForTimeout(1200);
  await expect(page.locator('.pane-content p', { hasText: 'pelican strategy' })).toBeInViewport();
});
