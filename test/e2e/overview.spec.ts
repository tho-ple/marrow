import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { activeView, card, glanceButton, launch, openSpec, waitForText, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

const editorCalls = (log: string) => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

test('a new spec starts from a prompt or from nothing; Create starts nothing, start /spec in its glance runs it (OPEN-1, START-2)', async () => {
  c = await launch({ setup: (_d, projects) => mkdirSync(path.join(projects, 'shop'), { recursive: true }) });
  const { page } = c;
  await page.click('#new-spec');
  await page.fill('.intake input[placeholder^="Folder"]', 'shop');
  await page.fill('textarea.intake-text', 'Show how long a card sits in its lane.');
  await expect(page.locator('.intake .preview')).toContainText('SHOP-1');
  await expect(page.locator('.intake .actions button')).toHaveText(['Cancel', 'Create', 'Create and start']);
  await page.click('.intake button:text-is("Create")');
  await expect(card(page, 'SHOP-1')).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).__cockpit.state.order.length)).toBe(0);
  await glanceButton(page, 'start /spec').click();
  await page.waitForFunction(() => (window as any).__cockpit.state.view !== null);
  const tab = await activeView(page);
  await waitForText(page, tab, 'stub got: /spec SHOP-1');
  expect(readFileSync(path.join(c.projects, 'shop', '.work', 'SHOP-1', 'ticket.md'), 'utf8')).toContain('Show how long a card sits in its lane.');

  await page.click('#new-spec');
  await page.fill('.intake input[placeholder^="Folder"]', 'shop');
  await page.fill('.intake input[placeholder^="Title"]', 'Tidy up');
  await page.click('.intake button:text-is("Create")');
  await expect(card(page, 'SHOP-2')).toHaveCount(1);
  await expect(card(page, 'SHOP-2').locator('.lbl')).toHaveText('Tidy up');
  await expect(page.locator('.ov-meta .ov-step')).toHaveText('spec');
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

  await openSpec(page, 'K-1');
  await expect(page.locator('.doctab.k-overview.active')).toHaveCount(1);
  await expect(page.locator('.ov-meta .ov-step')).toHaveText('work');
  // COCKPIT-7: the headline says it's my turn: docs I haven't read.
  await expect(page.locator('.ov-now[data-tone="you"] .ov-headline')).toHaveText('New docs to review');
  // debrief and testplan are written in the same instant: either order is oldest first.
  await expect(page.locator('.ov-strip .chip')).toHaveCount(6);
  const chips = await page.locator('.ov-strip .chip').allTextContents();
  expect([chips[0], [...chips.slice(1, 3)].sort(), ...chips.slice(3)]).toEqual(['specapproved●', ['debrief●', 'testplan●'], '○validate', '○review', '○open PR']);
  // VIEW-2: one timeline, newest first, no grouping by phase.
  await expect(page.locator('.ov-phase')).toHaveCount(0);
  await expect(page.locator('.ov-timeline li .ov-text')).toHaveText(['phase build → work, track dropped', 'built, waiting for my manual checks', 'passed', 'intake']);
  // The artifacts are in the explorer; task.md is not one of them.
  await expect(page.locator('[data-art$="/task.md"]')).toHaveCount(0);
  await expect(page.locator('[data-art=".work/K-1/debrief.md"]')).toHaveCount(1);
  await expect(page.locator('.ov-what[data-source="spec"] .ov-what-head')).toContainText('from spec.md · 1 requirements');

  await page.click('.ov-strip .doc-link:has-text("debrief")');
  await page.click('a.coderef:has-text("src/export.ts › exportCsv")');
  await expect.poll(() => editorCalls(calls)).toEqual([{ file: path.join(c.projects, 'shop', 'src', 'export.ts'), line: 1 }]);

  await page.locator('[data-art="#changes"]').click();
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
  await openSpec(page, 'K-2');
  const what = page.locator('.ov-what[data-source="ticket"]');
  await expect(what.locator('.tag.nospec')).toHaveText('no spec written');
  await expect(what.locator('.ov-what-body')).toHaveText('Move the date helpers into one file.');
  await expect(what.locator('.ov-criteria li')).toHaveText(['One import for all date helpers', 'No behaviour change']);
  await expect(page.locator('[data-art=".work/K-2/notes.md"]')).toHaveCount(1);
  await page.click('.ov-what-head a:has-text("ticket.md")');
  await expect(page.locator('.pane-doc .markdown h1, .markdown h1').first()).toContainText('K-2: Tidy helpers');
});

test('the new spec dialog: clicked fields take the typing and the paste, and there is no track to pick', async () => {
  c = await launch({ setup: (_d, projects) => mkdirSync(path.join(projects, 'shop'), { recursive: true }) });
  const { page } = c;
  await page.click('#new-spec');
  // Clicking the prompt moves the typing there.
  await page.click('textarea.intake-text');
  await page.keyboard.type('Line one');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Line two');
  // A real paste needs the real clipboard: what was on it goes back right after.
  await c.app.evaluate(async ({ clipboard, ClipboardItem }) => {
    // Every format, copied out: an item that read() returns can't be written back as it is.
    const items = await clipboard.read();
    (globalThis as any).savedClipboard = await Promise.all(
      items.map(async (it) => new ClipboardItem(Object.fromEntries(await Promise.all(it.types.map(async (t) => [t, await it.getType(t)] as const))))),
    );
    await clipboard.writeText(' and pasted');
  });
  try {
    await page.keyboard.press('Control+V');
    await expect(page.locator('textarea.intake-text')).toHaveValue('Line one\nLine two and pasted');
  } finally {
    await c.app.evaluate(async ({ clipboard }) => {
      const saved = (globalThis as any).savedClipboard;
      if (saved?.length) await clipboard.write(saved);
      else clipboard.clear();
    });
  }
  await expect(page.locator('.intake input[placeholder^="Folder"]')).toHaveValue('');
  await page.click('.intake input[placeholder^="Title"]');
  await page.keyboard.type('Typed title');
  await expect(page.locator('.intake input[placeholder^="Title"]')).toHaveValue('Typed title');

  await expect(page.locator('.intake .track-choice')).toHaveCount(0);
  // The one select is the workflow to start with, not a track.
  await expect(page.locator('.intake select:not(.intake-start)')).toHaveCount(0);

  await page.fill('.intake input[placeholder^="Folder"]', 'shop');
  await expect(page.locator('.intake .preview')).toContainText('SHOP-1');
  await page.click('.intake button:text-is("Create")');
  await expect(card(page, 'SHOP-1')).toHaveCount(1);
  await expect(page.locator('.ov-meta .ov-step')).toHaveText('spec');
  expect(readFileSync(path.join(c.projects, 'shop', '.work', 'SHOP-1', 'task.md'), 'utf8')).not.toMatch(/track:/);
});

test('the explorer lists what the agent wrote oldest first and marks what I have not read until I read it (VIEW-1, VIEW-3)', async () => {
  c = await launch({ items: [{ key: 'K-5', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n\nThe target.\n' } }] });
  const { page } = c;
  const dir = path.join(c.projects, 'shop', '.work', 'K-5');
  // Written by the agent after the spec, in this order: not alphabetical.
  await page.waitForTimeout(50);
  writeFileSync(path.join(dir, 'zz-notes.md'), '# Notes\n\nWhat I found.\n');
  await page.waitForTimeout(50);
  writeFileSync(path.join(dir, 'plan.md'), '# Plan\n\nThree steps.\n');

  await openSpec(page, 'K-5');
  const docs = page.locator('.branch.open [data-art^=".work/"] .lbl');
  await expect(docs).toHaveText(['spec', 'zz-notes', 'plan']);
  await expect(page.locator('.branch.open [data-art^=".work/"] .nmeta.new')).toHaveCount(3);
  await expect(page.locator('.glance .ov-headline')).toHaveText('New docs to review');

  // Reading every doc as it is now: nothing unread.
  for (const name of ['spec', 'zz-notes', 'plan']) {
    await page.locator(`[data-art=".work/K-5/${name}.md"]`).click();
    await expect(page.locator('.pane-content .path')).toContainText(`${name}.md`);
  }
  await page.locator('[data-art="#overview"]').click();
  await expect(page.locator('.branch.open [data-art^=".work/"] .nmeta.new')).toHaveCount(0);

  // The agent changes one: marked again.
  writeFileSync(path.join(dir, 'plan.md'), '# Plan\n\nFour steps.\n');
  await expect(page.locator('[data-art=".work/K-5/plan.md"] .nmeta.new')).toHaveCount(1, { timeout: 10_000 });
});

test('opening a work item shows where it stands and starts nothing; my checks and my own steps sit in the strip (COCKPIT-7)', async () => {
  c = await launch({ items: [{ key: 'K-7', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n\nThe target.\n' } }] });
  const { page } = c;
  const dir = path.join(c.projects, 'shop', '.work', 'K-7');
  await page.waitForTimeout(50);
  writeFileSync(path.join(dir, 'design.md'), '# Design\n\nOne module.\n');
  await page.waitForTimeout(50);
  writeFileSync(path.join(dir, 'tasks.md'), '# Tasks\n\n1. Build it.\n');

  // A click on the spec opens the overview: no Claude tab, no prompt.
  await openSpec(page, 'K-7');
  await expect(page.locator('.doctab.k-overview.active')).toBeVisible();
  await expect(page.locator('.center')).toHaveClass(/no-term/);
  await expect(page.locator('.ov-strip .chip .ov-chip-label')).toHaveText(['spec', 'design', 'tasks', 'validate', 'review', 'open PR']);
  await page.waitForTimeout(500);
  expect(c.prompts()).toEqual([]);

  // My checklist: added and ticked from the overview, kept in verify.md.
  await page.fill('.ov-check-add', 'export opens in Excel');
  await page.press('.ov-check-add', 'Enter');
  await expect(page.locator('.ov-strip .k-checks')).toHaveText('○checks0/1');
  expect(readFileSync(path.join(dir, 'verify.md'), 'utf8')).toContain('- [ ] export opens in Excel');
  await page.locator('.ov-checklist input[type=checkbox]').check();
  await expect(page.locator('.ov-strip .k-checks')).toHaveText('checks1/1');
  expect(readFileSync(path.join(dir, 'verify.md'), 'utf8')).toContain('- [x] export opens in Excel');
  // verify.md is mine: writing it doesn't count as a doc to review.
  await expect(page.locator('.ov-strip .chip.changed')).toHaveCount(3);

  // An own step runs only when I press it.
  await page.click('.ov-strip .k-own:has-text("open PR")');
  await expect.poll(() => c.prompts().map((p) => p.prompt)).toEqual(['/open-pr K-7']);
  expect(readFileSync(path.join(dir, 'task.md'), 'utf8')).toMatch(/· pr · started\n/);
});
