// Temporary: screenshots of the overview for a work item without spec.md (COCKPIT-2's real files).
import { test } from '@playwright/test';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { card, launch, ROOT } from './app';

test('shot', async () => {
  const src = path.join(ROOT, '.work', 'COCKPIT-2');
  const docs: Record<string, string> = {};
  for (const f of readdirSync(src)) if (f.endsWith('.md') && f !== 'task.md') docs[f] = readFileSync(path.join(src, f), 'utf8');
  const c = await launch({
    items: [{ key: 'COCKPIT-2', repo: 'cockpit', title: 'Workflow skills for Cockpit', phase: 'arch-gate', docs }],
    setup: (_d, projects) => {
      const task = readFileSync(path.join(src, 'task.md'), 'utf8').replace(/^repo: .*$/m, `repo: ${path.join(projects, 'cockpit')}`);
      writeFileSync(path.join(projects, 'cockpit', '.work', 'COCKPIT-2', 'task.md'), task);
    },
  });
  await c.page.setViewportSize({ width: 1500, height: 1000 }).catch(() => {});
  await card(c.page, 'COCKPIT-2').locator('button[title="Docs"]').click();
  await c.page.waitForSelector('.pane-overview.active');
  await c.page.waitForTimeout(800);
  await c.page.screenshot({ path: process.env.SHOT ?? 'shot.png' });
  await c.page.evaluate(() => {
    let el = document.querySelector('.ov') as HTMLElement | null;
    while (el && el.scrollHeight <= el.clientHeight) el = el.parentElement;
    if (el) el.scrollTop = el.scrollHeight;
  });
  await c.page.waitForTimeout(200);
  await c.page.screenshot({ path: (process.env.SHOT ?? 'shot.png').replace('.png', '-bottom.png') });
  await c.close();
});
