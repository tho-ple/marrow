import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, openSpec, tmp, waitForText, type Launched } from './app';

/**
 * Permission cards: the change, the risk, what "Always allow" saves, the keyboard; a resumed
 * chat's history; the shortcut sheet. MARROW_SHOTS=<folder> saves a screenshot at each step.
 */
let c: Launched;
test.afterEach(async () => c?.close());

const shot = async (page: Page, name: string) => {
  if (process.env.MARROW_SHOTS) await page.screenshot({ path: path.join(process.env.MARROW_SHOTS, `b-${name}.png`) });
};
const chat = (page: Page) => page.locator('.chat:not(.hidden)');
const say = async (page: Page, text: string) => {
  await chat(page).locator('.composer-input').fill(text);
  await chat(page).locator('.composer-input').press('Enter');
};
const tool = (page: Page, name: string, input: unknown) => say(page, `/tool ${name} ${JSON.stringify(input)}`);
const view = (page: Page) => page.evaluate(() => (window as any).__cockpit.state.view as string);
/** Past the moment in which the keyboard answers nothing. */
const armed = (page: Page) => page.waitForTimeout(650);

async function open(env: Record<string, string> = {}): Promise<{ page: Page; tab: string; repo: string }> {
  c = await launch({ items: [{ key: 'SHOP-2', repo: 'shop', title: 'Export orders as CSV', phase: 'work', docs: { 'spec.md': '# Spec: Export\n' } }], env: { COCKPIT_CHAT_STUB: '1', ...env } });
  const { page } = c;
  await page.setViewportSize({ width: 1500, height: 950 });
  await openSpec(page, 'SHOP-2');
  await page.locator('.draft .composer-input').fill('hello');
  await page.locator('.draft .composer-input').press('Enter');
  await expect(chat(page)).toBeVisible();
  const tab = await view(page);
  await waitForText(page, tab, 'stub got: hello');
  return { page, tab, repo: path.join(c.projects, 'shop') };
}

test('the card shows what a file tool changes, and what a Write overwrites', async () => {
  const { page, tab, repo } = await open();
  const card = page.locator('.perm-card');
  await tool(page, 'Edit', { file_path: path.join(repo, 'a.ts'), old_string: 'const a = 1;\nold();', new_string: 'const a = 2;' });
  await expect(card).toContainText('Claude wants to change a file');
  await expect(card.locator('.perm-file')).toHaveText(path.join(repo, 'a.ts'));
  await expect(card.locator('.dl.del')).toHaveText(['- const a = 1;', '- old();']);
  await expect(card.locator('.dl.add')).toHaveText('+ const a = 2;');
  await expect(card).not.toHaveClass(/risky/);
  await shot(page, 'edit');
  await card.locator('[data-act=allow]').click();
  await waitForText(page, tab, 'Allowed Edit');

  // A Write over an existing file: the difference, not just the new text.
  writeFileSync(path.join(repo, 'b.ts'), Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'));
  await tool(page, 'Write', { file_path: path.join(repo, 'b.ts'), content: Array.from({ length: 40 }, (_, i) => (i === 20 ? 'changed' : `line ${i}`)).join('\n') });
  await expect(card).toContainText('Overwrites the file that is there');
  await expect(card.locator('.dl.del')).toHaveText('- line 20');
  await expect(card.locator('.dl.add')).toHaveText('+ changed');
  await expect(card.locator('.dl.gap').first()).toContainText('17 unchanged lines');
  await shot(page, 'overwrite');
  await card.locator('[data-act=deny]').click();
  await waitForText(page, tab, 'Denied Write');

  // A long new file is cut, in a capped box, and can be shown whole.
  await tool(page, 'Write', { file_path: path.join(repo, 'new.ts'), content: Array.from({ length: 300 }, (_, i) => `row ${i}`).join('\n') });
  await expect(card).toContainText('New file');
  await expect(card.locator('.dl')).toHaveCount(80);
  expect((await card.locator('.tool-diff').boundingBox())!.height).toBeLessThan(260);
  await card.locator('.diff-more').click();
  await expect(card.locator('.dl')).toHaveCount(300);
  await card.locator('[data-act=deny]').click();
  await expect(card).toHaveCount(0);

  // Over a binary file there is no comparison, but it says that it overwrites.
  writeFileSync(path.join(repo, 'c.bin'), Buffer.from([1, 0, 2]));
  await tool(page, 'Write', { file_path: path.join(repo, 'c.bin'), content: 'x' });
  await expect(card).toContainText('no comparison');
  await card.locator('[data-act=deny]').click();

  await tool(page, 'NotebookEdit', { notebook_path: path.join(repo, 'n.ipynb'), cell_id: 'c1', new_source: 'print(1)' });
  await expect(card.locator('.dl')).toHaveText(['⋯ replaces cell c1', '+ print(1)']);
});

test('a risky request says why, can’t be allowed for always, and needs two strokes', async () => {
  const { page, tab, repo } = await open();
  const card = page.locator('.perm-card');
  await tool(page, 'Bash', { command: 'cd build && rm -rf . && git push --force' });
  await expect(card).toHaveClass(/risky/);
  await expect(card.locator('.perm-risk li')).toContainText(['Deletes folders', 'Deletes everything', 'force push']);
  await expect(card.locator('[data-act=always]')).toHaveCount(0);
  await expect(card.locator('.perm-always')).toHaveCount(0);
  await shot(page, 'risky');
  await armed(page);
  // Always is not offered: its key does nothing. The first stroke only focuses Allow.
  await page.keyboard.press('Control+Shift+Enter');
  await page.keyboard.press('Control+Enter');
  await expect(card.locator('[data-act=allow]')).toBeFocused();
  await expect(card).toHaveCount(1);
  await armed(page);
  await page.keyboard.press('Control+Enter');
  await expect(card).toHaveCount(0);
  await waitForText(page, tab, 'Allowed Bash, saved null.');
  await expect(chat(page).locator('.composer-input')).toBeFocused();

  // Main enforces it too, whatever the page sends.
  await tool(page, 'Edit', { file_path: path.join(repo, '..', 'elsewhere.ts'), old_string: 'a', new_string: 'b' });
  await expect(card.locator('.perm-risk')).toContainText('outside this session’s folder');
  await page.evaluate(async (t) => {
    const log = await (window as any).cockpit.chatLog(t);
    const req = log.events.filter((e: any) => e.t === 'permission').at(-1).req;
    await (window as any).cockpit.chatAnswer(t, req, { decision: 'always' });
  }, tab);
  await waitForText(page, tab, 'Allowed Edit, saved null.');
  expect(await page.evaluate(async (t) => (await (window as any).cockpit.chatLog(t)).events.filter((e: any) => e.t === 'permission-done').at(-1).decision, tab)).toBe('allow');
});

test('Always allow says which rule it saves, and where', async () => {
  const { page, tab } = await open();
  const card = page.locator('.perm-card');
  await say(page, '/ask');
  await expect(card.locator('.perm-always li')).toHaveText('Allow any command that starts with “echo”Bash(echo:*).claude/settings.local.json in shop (only you)');
  await expect(card.locator('.perm-always')).toBeVisible();
  await shot(page, 'always');
  await card.locator('[data-act=deny]').click();
  await tool(page, 'WebSearch', { query: 'x' });
  await expect(card.locator('.perm-always')).toContainText('this session only');
  await armed(page);
  await page.keyboard.press('Control+Shift+Enter');
  await waitForText(page, tab, 'Allowed WebSearch, saved [{"type":"addRules","rules":[{"toolName":"WebSearch"}],"behavior":"allow","destination":"session"}].');
});

test('permissions by keyboard: the first card, never by accident, never while typing', async () => {
  const { page, tab } = await open();
  const cards = page.locator('.perm-card');
  const input = chat(page).locator('.composer-input');
  await say(page, '/twice');
  await expect(cards).toHaveCount(2);
  await expect(cards.first().locator('[data-act=allow] kbd')).toHaveText('Ctrl ↵');
  await armed(page);

  // With a draft the keys are the draft's: Ctrl+Backspace deletes a word.
  await input.fill('two words');
  await page.keyboard.press('Control+Backspace');
  await expect(input).toHaveValue('two ');
  await expect(cards).toHaveCount(2);
  await input.fill('');
  // A note too, also when the focus is elsewhere.
  await cards.first().locator('.perm-note').fill('do something else');
  await input.focus();
  await page.keyboard.press('Control+Enter');
  await page.waitForTimeout(200);
  await expect(cards).toHaveCount(2);
  await cards.first().locator('.perm-note').fill('');
  await input.focus();

  // Held down, it answers one card; the next one is guarded, and nothing gets interrupted.
  await page.keyboard.down('Control');
  for (let i = 0; i < 8; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Control');
  await expect(cards).toHaveCount(1);
  await page.waitForTimeout(200);
  await expect(cards.locator('.perm-cmd')).toHaveText('echo two');
  await armed(page);
  await page.keyboard.press('Control+Backspace');
  await waitForText(page, tab, 'One allow, two deny.');

  // A second Ctrl+Enter after the last card doesn't stop Claude, as Enter in an empty field does.
  await say(page, '/slow');
  await page.keyboard.press('Control+Enter');
  await waitForText(page, tab, 'Slow done.', 20_000);

  // In a dialog the keys belong to the dialog.
  await tool(page, 'WebSearch', { query: 'x' });
  await expect(cards).toHaveCount(1);
  await armed(page);
  await page.keyboard.press('F1');
  await expect(page.locator('.modal .keys')).toBeVisible();
  await page.keyboard.press('Control+Enter');
  await page.waitForTimeout(200);
  await expect(cards).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Enter');
  await waitForText(page, tab, 'Allowed WebSearch');
});

test('questions by keyboard: digits pick, Enter answers', async () => {
  const { page, tab } = await open();
  const card = page.locator('.ask-card');
  await say(page, '/question');
  await expect(card).toBeVisible();
  await armed(page);
  // Nothing picked yet: Enter neither answers nor stops Claude.
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  await expect(card).toBeVisible();
  await page.keyboard.press('2');
  await expect(card.locator('.ask-opt.on')).toContainText('XLSX');
  await shot(page, 'question');
  await page.keyboard.press('Enter');
  await waitForText(page, tab, 'You chose XLSX.');

  await say(page, '/questions');
  await expect(card).toBeVisible();
  await armed(page);
  for (const k of ['1', '1', '3', 'Enter']) await page.keyboard.press(k);
  await waitForText(page, tab, 'Answers: Red; S, L.');

  await say(page, '/question');
  await expect(card).toBeVisible();
  await armed(page);
  await page.keyboard.type('3 rows, 2 columns');
  await expect(chat(page).locator('.composer-input')).toHaveValue('3 rows, 2 columns');
  await expect(card.locator('.ask-opt.on')).toHaveCount(0);
  await chat(page).locator('.composer-input').fill('');
  await page.keyboard.press('Control+Backspace');
  await waitForText(page, tab, 'No answer.');
});

test('the shortcut sheet opens with ? and F1, but not while typing', async () => {
  const { page } = await open();
  await chat(page).locator('.composer-input').focus();
  await page.keyboard.type('?');
  await expect(chat(page).locator('.composer-input')).toHaveValue('?');
  await expect(page.locator('.modal')).toHaveCount(0);
  await page.keyboard.press('F1');
  await expect(page.locator('.modal .keys section')).toHaveCount(6);
  await page.keyboard.press('F1');
  await expect(page.locator('.modal')).toHaveCount(1);
  await shot(page, 'shortcuts');
  await page.keyboard.press('Escape');
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press('?');
  await expect(page.locator('.modal .keys')).toBeVisible();
});

const SID = '11111111-2222-4333-8444-555555555555';
const history = () => {
  const f = path.join(tmp('history'), 'h.json');
  const m = (type: string, message: unknown) => ({ type, uuid: `${Math.random()}`, session_id: SID, parent_tool_use_id: null, message });
  writeFileSync(
    f,
    JSON.stringify([
      m('user', { role: 'user', content: 'Make the export stream' }),
      m('assistant', { id: 'm1', content: [{ type: 'text', text: 'I **will** stream it.' }] }),
      m('assistant', { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }] }),
      m('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'all green' }] }),
      m('user', { role: 'user', content: '<local-command-stdout>noise</local-command-stdout>' }),
      // Cut off in the middle: no result.
      m('assistant', { id: 'm2', content: [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'a.ts' } }] }),
    ]),
  );
  return f;
};
const resume = async (page: Page, cwd: string, prompt?: string) => {
  await page.evaluate(([cwd, id, prompt]) => (window as any).cockpit.openClaude({ cwd, args: ['--resume', id], prompt, item: null }), [cwd, SID, prompt] as const);
  await expect(chat(page)).toBeVisible();
};

test('a resumed chat shows what was said before, above what is new', async () => {
  c = await launch({ items: [{ key: 'S-1', repo: 'shop' }], env: { COCKPIT_CHAT_STUB: '1', COCKPIT_STUB_HISTORY: history() } });
  const { page } = c;
  await page.setViewportSize({ width: 1500, height: 950 });
  await resume(page, path.join(c.projects, 'shop'));
  const log = chat(page).locator('.chat-log');
  await expect(log.locator('.chat-history .turn-end')).toHaveText('Resumed');
  await expect(log.locator('.chat-history .bubble')).toHaveText(['Make the export stream']);
  await expect(log.locator('.chat-history .msg-text strong')).toHaveText('will');
  await expect(log.locator('.chat-history .tool[data-name="Bash"] .tool-out')).toHaveText('all green');
  await expect(log).not.toContainText('noise');
  // Nothing in it looks like live work, and no session was made to run.
  await expect(log.locator('.tool.running, .working')).toHaveCount(0);
  await expect(chat(page)).not.toHaveClass(/busy/);
  expect(c.prompts()).toEqual([]);
  expect(JSON.parse(readFileSync(path.join(c.data, 'sessions', `${SID}.json`), 'utf8')).status).toBe('ready');

  await say(page, 'go on');
  await waitForText(page, await view(page), 'stub got: go on');
  await shot(page, 'resumed');
  const order = await log.evaluate((el) => (el as HTMLElement).innerText);
  expect(order.indexOf('Make the export stream')).toBeLessThan(order.indexOf('Resumed'));
  expect(order.indexOf('Resumed')).toBeLessThan(order.indexOf('stub got: go on'));

  // A reload replays the log: once each, in the same order.
  await page.reload();
  await page.waitForSelector('.tree-body');
  await page.locator('.node.loose').first().click();
  await expect(chat(page).locator('.chat-history .bubble')).toHaveCount(1);
  await expect(chat(page).locator('.bubble')).toHaveText(['Make the export stream', 'go on']);
});

test('history that comes late stays above, without delaying the first prompt or showing it twice', async () => {
  const f = history();
  const past = JSON.parse(readFileSync(f, 'utf8'));
  // By the time it is read, the transcript has the new prompt already.
  writeFileSync(f, JSON.stringify([...past, { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: 'and now?' } }]));
  c = await launch({ items: [{ key: 'S-1', repo: 'shop' }], env: { COCKPIT_CHAT_STUB: '1', COCKPIT_STUB_HISTORY: f, COCKPIT_STUB_HISTORY_MS: '3000' } });
  const { page } = c;
  await resume(page, path.join(c.projects, 'shop'), 'and now?');
  await waitForText(page, await view(page), 'stub got: and now?');
  await expect(chat(page).locator('.chat-history')).toHaveCount(0);
  await expect(chat(page).locator('.chat-history')).toHaveCount(1);
  await expect(chat(page).locator('.bubble')).toHaveText(['Make the export stream', 'and now?']);
});

test('a transcript that can’t be read leaves a quiet line and a working chat', async () => {
  c = await launch({ items: [{ key: 'S-1', repo: 'shop' }], env: { COCKPIT_CHAT_STUB: '1', COCKPIT_STUB_HISTORY: path.join(tmp('none'), 'missing.json') } });
  const { page } = c;
  await resume(page, path.join(c.projects, 'shop'));
  await expect(chat(page).locator('.chat-note')).toHaveText('Earlier messages could not be loaded');
  await expect(chat(page).locator('.chat-error')).toHaveCount(0);
  await say(page, 'still here');
  await waitForText(page, await view(page), 'stub got: still here');
});
