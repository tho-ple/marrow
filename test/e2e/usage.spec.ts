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

test('the top bar shows the plan limits; the dialog shows them and where the tokens went', async () => {
  const shots = process.env.COCKPIT_SHOTS;
  const c = await launch({ env: { COCKPIT_CLAUDE_PROJECTS: transcripts() }, setup: (data) => writeFileSync(path.join(data, 'rate-limits.json'), limits(34, 81)) });
  try {
    const pill = c.page.locator('#usage-pill');
    await expect(pill).toContainText('34%');
    await expect(pill).toContainText('81%');
    await expect(pill.locator('.pct.l-warn')).toHaveText('81%');
    // No 5h / wk labels: the color says how close it is, the tooltip and a click say which is which.
    await expect(pill).toHaveText('34%81%');
    await expect(pill).toHaveAttribute('title', /5-hour limit: 34% used[\s\S]*Weekly limit: 81% used/);
    if (shots) await c.page.locator('header.bar').screenshot({ path: path.join(shots, 'usage-pill.png') });

    // Claude reports new limits: the pill follows without a reload.
    writeFileSync(path.join(c.data, 'rate-limits.json'), limits(52, 82));
    await expect(pill).toContainText('52%');

    await pill.click();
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
    if (shots) await c.page.locator('.modal').screenshot({ path: path.join(shots, 'usage-dialog.png') });
  } finally {
    await c.close();
  }
});

test('without reported limits the pill just says Usage', async () => {
  const c = await launch({ env: { COCKPIT_CLAUDE_PROJECTS: tmp('none') } });
  try {
    await expect(c.page.locator('#usage-pill')).toHaveText('Usage');
    await c.page.locator('#usage-pill').click();
    await expect(c.page.locator('.modal .usage')).toContainText('No limits reported yet');
  } finally {
    await c.close();
  }
});
