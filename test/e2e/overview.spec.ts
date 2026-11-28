import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { activeView, card, launch, waitForText, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

const editorCalls = (log: string) => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

test('a new work item starts from a prompt or from nothing, and Create and start runs /spec', async () => {
  c = await launch({ setup: (_d, projects) => mkdirSync(path.join(projects, 'shop'), { recursive: true }) });
  const { page } = c;
  await page.click('#new-item');
  await page.fill('.intake input[placeholder="Filter repos…"]', 'shop');
  await page.fill('textarea.intake-text', 'Show how long a card sits in its lane.');
  await expect(page.locator('.intake .preview')).toContainText('SHOP-1');
  await page.click('.intake button:has-text("Create and start")');
  await page.waitForFunction(() => (window as any).__cockpit.state.view !== 'board');
  const tab = await activeView(page);
  await waitForText(page, tab, 'stub got: /spec SHOP-1');
  expect(readFileSync(path.join(c.projects, 'shop', '.work', 'SHOP-1', 'ticket.md'), 'utf8')).toContain('Show how long a card sits in its lane.');

  await page.click('.tab.board-tab');
  await page.click('#new-item');
  await page.fill('.intake input[placeholder="Filter repos…"]', 'shop');
  await page.fill('.intake input[placeholder^="Title"]', 'Tidy up');
  await page.click('.intake button:text-is("Create")');
  await expect(card(page, 'SHOP-2')).toHaveCount(1);
  await expect(card(page, 'SHOP-2').locator('.title')).toHaveText('Tidy up');
  await expect(card(page, 'SHOP-2').locator('.progress-n')).toHaveText('0/2');
});

test('the overview shows where the work item is, and code in docs and the diff opens in the editor in one click', async () => {
  c = await launch({
    items: [
      {
        key: 'K-1',
        repo: 'shop',
        phase: 'build',
        docs: {
          'spec.md': '# Spec\n\n- **SH-1** Orders export as CSV. Done when: one row per order.\n',
          'testplan.md': '# Plan\n\n- **T01** unit · SH-1. one row per order\n\n```\nT01  src/export.test.ts › writes one row per order\n```\n',
          'debrief.md': '# Debrief\n\n## Critical parts\n\n- The export streams: `src/export.ts › exportCsv`.\n',
        },
      },
    ],
    setup: (data, projects) => {
      const repo = path.join(projects, 'shop');
      const task = path.join(repo, '.work', 'K-1', 'task.md');
      writeFileSync(task, readFileSync(task, 'utf8') + '- 2026-11-28 · spec · passed\n- 2026-11-28 · build · built, waiting for my manual checks\n');
      writeFileSync(path.join(repo, '.gitignore'), '.work/\n');
      mkdirSync(path.join(repo, 'src'), { recursive: true });
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
      execFileSync('git', ['add', '.gitignore'], { cwd: repo });
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'base'], { cwd: repo });
      writeFileSync(path.join(repo, 'src', 'export.ts'), 'export function exportCsv() {\n  return 1;\n}\n');
      writeFileSync(path.join(repo, 'src', 'export.test.ts'), "import { exportCsv } from './export';\nit('writes one row per order', () => {});\n");
      writeFileSync(path.join(repo, 'src', 'other.ts'), 'export const x = 1;\n');
      writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ projectsRoot: projects, notify: false, editor: '' }));
    },
  });
  const { page } = c;
  // A test run records editor calls in its data folder instead of starting Rider.
  const calls = path.join(c.data, 'editor-calls.jsonl');

  await card(page, 'K-1').locator('button[title="Docs"]').click();
  await expect(page.locator('.pane-overview.active')).toHaveCount(1);
  await expect(page.locator('.ov-now .ov-phase-name')).toHaveText('work');
  await expect(page.locator('.ov-now .tag.wait')).toHaveCount(1);
  // VIEW-2: one timeline, newest first, no grouping by phase.
  await expect(page.locator('.ov-phase')).toHaveCount(0);
  await expect(page.locator('.ov-timeline li .ov-text')).toHaveText(['built, waiting for my manual checks', 'passed', 'intake']);
  await expect(page.locator('.ov-docs .doc-link', { hasText: 'task' })).toHaveCount(0);
  await expect(page.locator('.ov-what[data-source="spec"] .ov-what-head')).toContainText('from spec.md · 1 requirements');
  await expect(page.locator('.ov-doclist .ov-gist-title', { hasText: 'Debrief' })).toHaveCount(1);

  await page.click('.ov-docs .doc-link:has-text("debrief")');
  await page.click('a.coderef:has-text("src/export.ts › exportCsv")');
  await expect.poll(() => editorCalls(calls)).toEqual([{ file: path.join(c.projects, 'shop', 'src', 'export.ts'), line: 1 }]);

  await page.click('.pane-diff');
  await expect(page.locator('.diff-bar .diff-scope')).toHaveText('Next commit');
  await expect(page.locator('.dgroup.g-docs')).toContainText('· 2');
  await expect(page.locator('.dgroup.g-loose')).toContainText('· 1');
  const exp = page.locator('details.dfile[data-path="src/export.ts"]');
  await expect(exp.locator('.dwhy')).toContainText('SH-1');
  await exp.locator('summary').click();
  await expect(exp.locator('.dm-where').first()).toContainText('debrief › Critical parts');
  await expect(exp.locator('.dm-via')).toContainText('covered by src/export.test.ts');
  await exp.locator('td.ln[data-line="2"]').last().click();
  await expect.poll(() => editorCalls(calls).at(-1)).toEqual({ file: path.join(c.projects, 'shop', 'src', 'export.ts'), line: 2 });
  await exp.locator('.dm-where').first().click();
  await expect(page.locator('.pane-content .path')).toContainText('debrief.md');
});

test('without a spec, the overview says what the work item is from its ticket, and each doc in a line', async () => {
  c = await launch({
    items: [
      {
        key: 'K-2',
        repo: 'shop',
        phase: 'build',
        docs: {
          'ticket.md': [
            '# K-2: Tidy helpers',
            '',
            '## Description',
            'Move the date helpers into one file.',
            '',
            '## Acceptance criteria',
            '- One import for all date helpers',
            '- No behaviour change',
          ].join('\n'),
          'notes.md': '# Where the helpers are\n\nThree copies: orders, invoices and export.\n',
        },
      },
    ],
  });
  const { page } = c;
  await card(page, 'K-2').locator('button[title="Docs"]').click();
  const what = page.locator('.ov-what[data-source="ticket"]');
  await expect(what.locator('.tag.nospec')).toHaveText('no spec written');
  await expect(what.locator('.ov-what-body')).toHaveText('Move the date helpers into one file.');
  await expect(what.locator('.ov-criteria li')).toHaveText(['One import for all date helpers', 'No behaviour change']);
  await expect(page.locator('.ov-doclist li', { hasText: 'Where the helpers are' })).toContainText('Three copies: orders, invoices and export.');
  await page.click('.ov-what-head a:has-text("ticket.md")');
  await expect(page.locator('.pane-doc .markdown h1, .markdown h1').first()).toContainText('K-2: Tidy helpers');
});

test('the new work item dialog: clicked fields take the typing and the paste, and there is no track to pick', async () => {
  c = await launch({ setup: (_d, projects) => mkdirSync(path.join(projects, 'shop'), { recursive: true }) });
  const { page } = c;
  await page.click('#new-item');
  // The repo filter has focus first; clicking the prompt must move the typing there.
  await page.click('textarea.intake-text');
  await page.keyboard.type('Line one');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Line two');
  await c.app.evaluate(({ clipboard }) => clipboard.writeText(' and pasted'));
  await page.keyboard.press('Control+V');
  await expect(page.locator('textarea.intake-text')).toHaveValue('Line one\nLine two and pasted');
  await expect(page.locator('.intake input[placeholder^="Filter"]')).toHaveValue('');
  await page.click('.intake input[placeholder^="Title"]');
  await page.keyboard.type('Typed title');
  await expect(page.locator('.intake input[placeholder^="Title"]')).toHaveValue('Typed title');

  await expect(page.locator('.intake .track-choice')).toHaveCount(0);
  await expect(page.locator('.intake select')).toHaveCount(0);

  await page.fill('.intake input[placeholder="Filter repos…"]', 'shop');
  await expect(page.locator('.intake .preview')).toContainText('SHOP-1');
  await page.click('.intake button:text-is("Create")');
  await expect(card(page, 'SHOP-1').locator('.phase')).toHaveText('spec');
  expect(readFileSync(path.join(c.projects, 'shop', '.work', 'SHOP-1', 'task.md'), 'utf8')).not.toMatch(/track:/);
});

test('the overview lists what the agent wrote oldest first, marks what I have not read, and that puts the session in In review (VIEW-1, VIEW-3)', async () => {
  c = await launch({ items: [{ key: 'K-5', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n\nThe target.\n' } }] });
  const { page } = c;
  const dir = path.join(c.projects, 'shop', '.work', 'K-5');
  // Written by the agent after the spec, in this order: not alphabetical.
  await page.waitForTimeout(50);
  writeFileSync(path.join(dir, 'zz-notes.md'), '# Notes\n\nWhat I found.\n');
  await page.waitForTimeout(50);
  writeFileSync(path.join(dir, 'plan.md'), '# Plan\n\nThree steps.\n');

  // A session of the item, idle: an unread doc puts it in In review.
  await card(page, 'K-5').locator('button:has-text("start")').click();
  const tab = await activeView(page);
  await waitForText(page, tab, 'stub got: Work on K-5');
  await page.click('.tab.board-tab');
  const lane = (title: string) => page.locator('section.lane', { has: page.locator(`.lane-title:text-is("${title}")`) });
  await expect(lane('In review').locator('.card[data-key="K-5"]')).toHaveCount(1, { timeout: 10_000 });

  await card(page, 'K-5').locator('button[title="Docs"]').click();
  await expect(page.locator('.ov-doclist .doc-link')).toHaveText(['spec●', 'zz-notes●', 'plan●']);
  await expect(page.locator('.ov-doclist .doc-link.changed')).toHaveCount(3);

  // Reading every doc as it is now: nothing unread, the session goes back to Idle.
  for (const name of ['spec', 'zz-notes', 'plan']) {
    await page.click(`.ov-doclist .doc-link[data-rel$="/${name}.md"]`);
    await expect(page.locator('.pane-content .path')).toContainText(`${name}.md`);
    await page.click('a.back');
  }
  await expect(page.locator('.ov-doclist .doc-link.changed')).toHaveCount(0);
  await page.click('.tab.board-tab');
  await expect(lane('Idle').locator('.card[data-key="K-5"]')).toHaveCount(1, { timeout: 10_000 });

  // The agent changes one: marked again, back in In review.
  writeFileSync(path.join(dir, 'plan.md'), '# Plan\n\nFour steps.\n');
  await expect(lane('In review').locator('.card[data-key="K-5"]')).toHaveCount(1, { timeout: 10_000 });
});
