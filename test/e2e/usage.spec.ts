import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, tmp } from './app';

const hours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();
const limits = (five: number, week: number) => JSON.stringify({ fiveHour: { pct: five, resetsAt: hours(2) }, week: { pct: week, resetsAt: hours(80) }, at: new Date().toISOString() });

function transcripts(): string {
  const dir = tmp('claude-projects');
  const line = (id: string, cwd: string, model: string, out: number) =>
    JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), cwd, requestId: `r${id}`, message: { id, model, usage: { input_tokens: 10, cache_creation_input_tokens: 1000, cache_read_input_tokens: 50_000, output_tokens: out } } });
  mkdirSync(path.join(dir, 'C--Projekte-cockpit'), { recursive: true });
  writeFileSync(
    path.join(dir, 'C--Projekte-cockpit', 's1.jsonl'),
    [line('1', 'C:\\Projekte\\cockpit', 'claude-opus-5-5', 4000), line('1', 'C:\\Projekte\\cockpit', 'claude-opus-5-5', 4000), line('2', 'C:\\Projekte\\kanban', 'claude-haiku-5-5', 500)].join('\n') + '\n',
  );
  return dir;
}

test('usage sits at the bottom left as two bars; opened, it says when they reset and where the tokens went (IDE-8)', async () => {
  const shots = process.env.COCKPIT_SHOTS;
  const c = await launch({ env: { COCKPIT_CLAUDE_PROJECTS: transcripts() }, setup: (data) => writeFileSync(path.join(data, 'rate-limits.json'), limits(34, 81)) });
  try {
    const panel = c.page.locator('#usage');
    const rows = panel.locator('.u-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('5 h');
    await expect(rows.nth(0)).toContainText('34%');
    await expect(rows.nth(1).locator('.u-pct.l-warn')).toHaveText('81%');
    await expect(rows.nth(0)).toHaveAttribute('title', /5 h: 34% used, resets/);
    await expect(panel.locator('.u-more')).toHaveCount(0);
    if (shots) await panel.screenshot({ path: path.join(shots, 'usage-panel.png') });

    // Claude reports new limits: the bars follow without a reload.
    writeFileSync(path.join(c.data, 'rate-limits.json'), limits(52, 82));
    await expect(rows.nth(0)).toContainText('52%');

    // Opened: reset times and the top folders of the week.
    await panel.click();
    await expect(panel.locator('.u-reset')).toHaveCount(2);
    await expect(panel.locator('.u-proj').first()).toContainText('cockpit');

    // The details are one more click away.
    await panel.locator('button:has-text("details")').click();
    const dlg = c.page.locator('.modal .usage');
    await expect(dlg.locator('.limit-row').first()).toContainText('52%');
    await expect(dlg.locator('.limit-row').first()).toContainText(/resets in (1h 5\dm|2h 0m)/);
    await expect(dlg.locator('.limit-row').nth(1)).toContainText('getting close');
    // The message logged twice counts once: 10 + 1000 + 4000.
    const projects = dlg.locator('.usage-cols > div').first().locator('tbody tr');
    await expect(projects.first()).toContainText('cockpit');
    await expect(projects.first()).toContainText('5.0k');
    await expect(projects.nth(1)).toContainText('kanban');
    await expect(dlg.locator('.usage-cols > div').nth(1)).toContainText('opus-5-5');
  } finally {
    await c.close();
  }
});

test('without reported limits the bars are empty and opening says why', async () => {
  const c = await launch({ env: { COCKPIT_CLAUDE_PROJECTS: tmp('none') } });
  try {
    await expect(c.page.locator('#usage .u-pct')).toHaveText(['–', '–']);
    await c.page.locator('#usage').click();
    await expect(c.page.locator('#usage')).toContainText('No limits reported yet');
  } finally {
    await c.close();
  }
});
