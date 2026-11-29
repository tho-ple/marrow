import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { card, launch, ROOT, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

const shots = process.env.COCKPIT_SHOTS;
const shot = async (name: string) => {
  if (shots) await c.page.screenshot({ path: path.join(shots, `${name}.png`) });
};

test('a workflow is edited as a graph, runs from the overview, and I see only its checks (COCKPIT-8)', async () => {
  c = await launch({
    items: [{ key: 'K-1', repo: 'shop', phase: 'spec', title: 'Update markdown-it to 15', docs: { 'ticket.md': '# K-1: Update markdown-it to 15\n\nUpdate markdown-it from 14 to 15.\n' } }],
  });
  const { page } = c;
  const repo = path.join(c.projects, 'shop');
  // The check passes once ok.txt exists: the test plays the agent fixing it.
  writeFileSync(path.join(repo, 'check.js'), "process.exit(require('fs').existsSync('ok.txt') ? 0 : 1);\n");

  await card(page, 'K-1').locator('button[title="Docs"]').click();
  await page.click('.ov-wf');
  const row = page.locator('.wf-pick-row[data-id="dependency-update"]');
  await expect(row).toContainText('Dependency update');
  await expect(row.locator('.wf-auto')).toHaveText('automated');

  // ---- the editor: nodes top to bottom, the loop drawn back to its step ----
  await row.locator('button:text-is("edit")').click();
  const nodes = page.locator('.wf-node');
  await expect(nodes).toHaveCount(6);
  await expect(nodes.locator('.wf-kind')).toHaveText(['step', 'check', 'step', 'check', 'check', 'step']);
  await expect(page.locator('.wf-loops path')).toHaveCount(1);
  await expect(page.locator('.wf-loops text')).toHaveText('↺ ≤3');
  await shot('0-editor-top');
  await page.fill('.wf-node[data-id="installs"] .wf-run', 'node -v');
  await page.fill('.wf-node[data-id="tests"] .wf-run', 'node check.js');
  // A gate at the end makes it semi: the run stops for me there.
  await page.locator('.wf-add').last().click();
  await page.click('.wf-link [data-add="gate"]');
  await expect(page.locator('.wf-problems')).toHaveText('gate "gate-1" says nothing to show');
  await page.fill('.wf-node[data-id="gate-1"] textarea', 'the PR description');
  await page.fill('.wf-node[data-id="gate-1"] .wf-id', 'pr-text');
  await expect(page.locator('.wf-problems')).toHaveText('');
  await expect(page.locator('.wf-badge .wf-auto')).toHaveText('semi');
  await page.click('.wf-more summary:has-text("What the agent gets")');
  await expect(page.locator('.wf-preview')).toContainText('7. gate `pr-text`: stop for me. the PR description');
  await page.selectOption('.wf-where', 'repo');
  await shot('1-editor');
  await page.click('.wf-save-run');

  // Saved into the repo; mine stays as it was.
  const saved = readFileSync(path.join(repo, '.work', 'workflows', 'dependency-update.md'), 'utf8');
  expect(saved).toContain('run: node check.js');
  expect(saved).toContain('- gate: pr-text\n    ask: the PR description');
  expect(readFileSync(path.join(c.data, 'workflows', 'dependency-update.md'), 'utf8')).toContain('run: npm test');

  // ---- the run: a new Claude tab with the compiled instructions ----
  await expect.poll(() => c.prompts().some((p) => p.prompt.includes('Run the workflow "Dependency update" for K-1.'))).toBe(true);
  const prompt = c.prompts().find((p) => p.prompt.includes('Run the workflow'))!;
  expect(prompt.ticket).toBe('K-1');
  expect(prompt.prompt).toContain('verify K-1 tests --repo');
  const dir = path.join(repo, '.work', 'K-1');
  expect(existsSync(path.join(dir, 'workflow.md'))).toBe(true);

  await page.click('.tab.board-tab');
  await card(page, 'K-1').locator('button[title="Docs"]').click();
  await expect(page.locator('.ov-meta .ov-step')).toHaveText('work');
  await expect(page.locator('.ov-strip .chip')).toHaveText(['✓specskipped', '○bump', '○installs', '○fix', '○tests', '○changelog', '○pr', '○pr-text']);

  // ---- the agent records each node with cockpit-cli, as the prompt tells it ----
  const cli = (...args: string[]) => {
    try {
      return execFileSync('node', [path.join(ROOT, 'dist', 'cockpit-cli.js'), ...args, '--repo', repo], { cwd: repo, encoding: 'utf8' });
    } catch (e) {
      return String((e as { stdout: string }).stdout);
    }
  };
  cli('step', 'K-1', 'bump', 'markdown-it 14.1 → 15.0');
  expect(cli('verify', 'K-1', 'installs')).toContain('ok · installs');
  cli('step', 'K-1', 'fix', 'nothing to fix yet');
  expect(cli('verify', 'K-1', 'tests')).toContain('round 1 of 3: go back to step `fix`');
  await expect(page.locator('.ov-verify li[data-check="tests"]')).toHaveClass(/v-fail/);
  await expect(page.locator('.ov-strip .chip.st-failed')).toHaveText('✗testsexit 1');
  writeFileSync(path.join(repo, 'ok.txt'), '');
  cli('step', 'K-1', 'fix', 'renamed the plugin option');
  expect(cli('verify', 'K-1', 'tests')).toContain('ok · tests');
  cli('verify', 'K-1', 'changelog', '--evidence', 'one breaking change: linkify is off by default; turned it on in render.ts');
  cli('step', 'K-1', 'pr', 'draft PR #12');
  expect(cli('gate', 'K-1', 'pr-text')).toContain('STOP');

  // ---- what I see: the headline, the checks I asked for, nothing else ----
  await expect(page.locator('.ov-now[data-tone="you"] .ov-headline')).toHaveText('Dependency update waits for you: the PR description');
  const v = page.locator('.ov-verify');
  await expect(v.locator('.ov-verify-count')).toHaveText('3/3 passed');
  await expect(v.locator('.ov-verify-list li .v-id')).toHaveText(['tests', 'changelog']);
  await expect(v.locator('li[data-check="tests"] .v-how')).toHaveText('ran node check.js · exit 0 · ' + (await v.locator('li[data-check="tests"] .v-how').textContent())!.split(' · ')[2] + ' · 2 runs');
  await expect(v.locator('li[data-check="changelog"] .v-how')).toHaveText('agent: one breaking change: linkify is off by default; turned it on in render.ts');
  await expect(v.locator('.ov-verify-hidden')).toHaveText('1 more passed: not shown, as the workflow asks.');
  await expect(page.locator('.ov-strip .chip.st-wait')).toHaveText('◐pr-text');
  await shot('2-waits-at-gate');

  // ---- I let it go on: the session gets a short prompt, the gate is passed ----
  await page.click('.ov-act[data-action="continue-workflow"]');
  await expect.poll(() => c.prompts().some((p) => p.prompt.startsWith('I looked at gate `pr-text`'))).toBe(true);
  await page.click('.tab.board-tab');
  await card(page, 'K-1').locator('button[title="Docs"]').click();
  await expect(page.locator('.ov-now[data-tone="done"] .ov-headline')).toHaveText('Dependency update finished · 3/3 checks passed');
  await expect(page.locator('.ov-verify[data-status="finished"]')).toHaveCount(1);
  await shot('3-finished');
});
