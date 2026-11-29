import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, openSpec, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

const item = { key: 'APP-1', repo: 'app', phase: 'work', docs: { 'ticket.md': '# Bump yaml\n\nUpdate yaml to the latest version.\n' } };

async function openOverview(page: Launched['page']) {
  await openSpec(page, 'APP-1');
  await page.locator('[data-art="#overview"]').click();
  await expect(page.locator('.doctab.k-overview.active')).toHaveCount(1);
}
/** The overview's sections start open now; this keeps one open whatever I did before. */
const openSection = (page: Launched['page'], id: string) => page.locator(`details.ov-sec[data-sec="${id}"]`).evaluate((d) => ((d as HTMLDetailsElement).open = true));

test('the editor shows a workflow as a column from the prompt to the report, and saves what I change', async () => {
  c = await launch({ items: [item] });
  const { page } = c;
  await openOverview(page);
  await openSection(page, 'workflow');
  await page.click('.wf-starter button:has-text("edit workflows")');

  // The default one is there on first start: steps, checks with a loop, a gate.
  await expect(page.locator('.wf-list li')).toHaveCount(1);
  await expect(page.locator('.wf-name')).toHaveValue('Dependency update');
  await expect(page.locator('.wf-node')).toHaveCount(7);
  await expect(page.locator('.wf-node .wf-kind')).toHaveText(['Step', 'Step', 'Check', 'Check', 'Check', 'Gate', 'Step']);
  await expect(page.locator('.wf-badge')).toHaveText('automated · stops only on a failed check');
  // Two checks loop back to "fix": two arrows.
  await expect(page.locator('svg.wf-loops path.wf-loop')).toHaveCount(2);
  await page.screenshot({ path: path.join('test-results', 'workflow-editor-open.png') });

  // A gate that always stops makes it human-in-the-loop.
  await page.locator('.wf-node.k-gate select').selectOption('always');
  await expect(page.locator('.wf-badge')).toHaveText('stops for you 1×');
  // A new check right before the PR, which shows only when it fails.
  await page.locator('[data-insert="6:check"]').click({ force: true });
  await expect(page.locator('.wf-node')).toHaveCount(8);
  await expect(page.locator('.wf-save')).toBeDisabled();
  await expect(page.locator('.wf-problems li')).toHaveText(['check 7 has no text']);
  const fresh = page.locator('.wf-node').nth(6);
  await fresh.locator('input.wf-text').fill('Build works');
  await fresh.locator('input.wf-cmd').fill('npm run build');
  await fresh.locator('select').nth(1).selectOption('on-fail');
  await page.click('.wf-save');
  await expect(page.locator('.toast')).toContainText('Dependency update saved.');

  const saved = readFileSync(path.join(c.data, 'workflows', 'dependency-update.md'), 'utf8');
  expect(saved).toContain('stop: always');
  expect(saved).toMatch(/- check: Build works\n\s+id: check-1\n\s+run: npm run build\n\s+show: on-fail/);
  await page.screenshot({ path: path.join('test-results', 'workflow-editor.png') });
});

test('a run: the agent gets one line, works, and Marrow re-runs the checks and reports what it saw', async () => {
  c = await launch({
    items: [item],
    setup: (data) => {
      mkdirSync(path.join(data, 'workflows'), { recursive: true });
      writeFileSync(
        path.join(data, 'workflows', 'quick.md'),
        [
          '---',
          'name: Quick update',
          'nodes:',
          '  - step: Do the update',
          '    id: update',
          '  - check: Types are clean',
          '    id: types',
          '    run: node -e "process.exit(0)"',
          '    show: on-fail',
          '  - check: Tests pass',
          '    id: tests',
          '    run: node -e "console.log(\'1 failed\'); process.exit(1)"',
          '  - check: Changelog read',
          '    id: changelog',
          '    evidence: note',
          '---',
          '',
        ].join('\n'),
      );
    },
  });
  const { page } = c;
  await openOverview(page);
  await openSection(page, 'workflow');
  await expect(page.locator('.wf-pick option')).toHaveText(['Quick update · automated']);
  await page.click('.wf-starter button:has-text("run")');

  // The agent gets one line; the instructions are in the snapshot.
  await expect.poll(() => c.prompts().map((p) => p.prompt)).toContain('Run the workflow "Quick update" for APP-1: follow "How to run" in .work/APP-1/workflow.md.');
  const dir = path.join(c.projects, 'app', '.work', 'APP-1');
  const snap = readFileSync(path.join(dir, 'workflow.md'), 'utf8');
  expect(snap).toContain('3. [tests] Check: Tests pass.');

  // What the agent writes as it goes: done, and it says the tests pass.
  await openOverview(page);
  writeFileSync(path.join(dir, 'run.md'), '- [x] update · yaml 2.8 → 2.9\n- [x] types\n- [x] tests · all green\n');
  await expect(page.locator('.ov-strip .chip')).toHaveText([/update/, /Types are clean/, /Tests pass/, /Changelog read/]);
  mkdirSync(path.join(dir, 'evidence'), { recursive: true });
  writeFileSync(path.join(dir, 'evidence', 'changelog.md'), 'No breaking changes in 2.9.\n');
  writeFileSync(path.join(dir, 'run.md'), '- [x] update · yaml 2.8 → 2.9\n- [x] types\n- [x] tests · all green\n- [x] changelog · read it, nothing breaking\n');

  // Through: Marrow re-runs the commands by itself and trusts the exit code, not the agent.
  await expect(page.locator('.ov-now .ov-headline')).toHaveText('Check failed: Tests pass', { timeout: 20_000 });
  await expect(page.locator('.ov-now')).toHaveAttribute('data-tone', 'you');
  const rows = page.locator('.wf-row');
  // "Types are clean" passed and shows only on a failure: out of sight.
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveClass(/r-fail/);
  await expect(rows.nth(0)).toContainText('Marrow re-ran it');
  await expect(rows.nth(0)).toContainText('agent said otherwise');
  await expect(rows.nth(0).locator('pre')).toHaveText('1 failed');
  await expect(rows.nth(1)).toHaveClass(/r-pass/);
  await expect(rows.nth(1)).toContainText('agent says');
  await expect(rows.nth(1).locator('.wf-ev a')).toHaveText('changelog.md');
  await expect(page.locator('.wf-hidden')).toContainText('1 more check out of sight');
  await expect(page.locator('.ov-strip .chip.st-fail')).toHaveText(/Tests pass/);
  expect(existsSync(path.join(dir, 'verified.json'))).toBe(true);
  await page.screenshot({ path: path.join('test-results', 'workflow-report.png') });
});

test('a new spec can start with a workflow instead of /spec: one prompt, then it runs', async () => {
  c = await launch({ setup: (_d, projects) => mkdirSync(path.join(projects, 'shop'), { recursive: true }) });
  const { page } = c;
  await page.click('#new-spec');
  await page.fill('.intake input[placeholder^="Folder"]', 'shop');
  await page.fill('textarea.intake-text', 'Update yaml to the latest version.');
  await expect(page.locator('.intake-start option')).toHaveCount(1);
  await page.locator('.intake-start').selectOption({ label: 'Dependency update · automated · stops only on a failed check' });
  await expect(page.locator('.tpl[data-start="workflow"]')).toHaveClass(/on/);
  await page.screenshot({ path: path.join('test-results', 'workflow-intake.png') });
  await page.click('.intake button:has-text("Create and start")');
  await expect.poll(() => c.prompts().map((p) => p.prompt)).toContain('Run the workflow "Dependency update" for SHOP-1: follow "How to run" in .work/SHOP-1/workflow.md.');
  // The workflow says what has to happen: no spec phase to wait in.
  const task = readFileSync(path.join(c.projects, 'shop', '.work', 'SHOP-1', 'task.md'), 'utf8');
  expect(task).toMatch(/phase: work/);
  expect(task).toContain('workflow · started');
});
