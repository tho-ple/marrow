import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { launch, openSpec, waitForText, type Launched } from './app';

/**
 * CHAT-1, CHAT-2: a Claude session as a chat (t3code's composer), the review panel with the
 * artifacts and changes next to it, and the spec features around both: the first prompt is mine,
 * a permission request puts the spec in Input, the session belongs to the spec.
 * MARROW_SHOTS=<folder> saves a screenshot at each step.
 */
let c: Launched;
test.afterEach(async () => c?.close());

const shot = async (page: Page, name: string) => {
  if (process.env.MARROW_SHOTS) await page.screenshot({ path: path.join(process.env.MARROW_SHOTS, `${name}.png`) });
};
const view = (page: Page) => page.evaluate(() => (window as any).__cockpit.state.view as string);
const say = async (page: Page, text: string) => {
  await page.locator('.chat:not(.hidden) .composer-input').fill(text);
  await page.locator('.chat:not(.hidden) .composer-input').press('Enter');
};

test('a spec’s session is a chat: first prompt, permission, question, edits, modes, review panel (CHAT-1, CHAT-2)', async () => {
  c = await launch({
    items: [{ key: 'SHOP-2', repo: 'shop', title: 'Export orders as CSV', phase: 'work', docs: { 'spec.md': '# Spec: Export\n\n## In short\n- A CSV button.\n', 'debrief.md': '# Debrief\n\nok\n' } }],
    env: { COCKPIT_CHAT_STUB: '1' },
  });
  const { page } = c;
  await page.setViewportSize({ width: 1500, height: 950 });

  // No session yet: the spec offers its first prompt; nothing runs until I send one.
  await openSpec(page, 'SHOP-2');
  await expect(page.locator('.center')).toHaveClass(/drafting/);
  await expect(page.locator('.draft-hero h2')).toHaveText('Export orders as CSV');
  expect(c.prompts()).toEqual([]);
  await shot(page, 'c1-draft');

  // Typing / offers the commands and skills.
  await page.locator('.draft .composer-input').fill('/con');
  await expect(page.locator('.draft .cmd-menu li')).toHaveText(['/continue']);
  await page.locator('.draft .composer-input').fill('Make the export stream');
  await page.locator('.draft .composer-input').press('Enter');
  await expect(page.locator('.chat:not(.hidden)')).toBeVisible();
  const tab = await view(page);
  // AUTO-1: sessions start in auto unless I chose otherwise.
  await waitForText(page, tab, 'stub got: Make the export stream (mode auto)');
  await expect(page.locator('.chat:not(.hidden) .composer-pill:not(.ghost)')).toHaveText('Auto');
  await expect(page.locator('.center')).not.toHaveClass(/drafting/);
  expect(c.prompts().map((p) => [p.prompt, p.ticket])).toEqual([['Make the export stream', 'SHOP-2']]);
  // The session belongs to the spec, in the explorer and the sessions strip.
  await expect(page.locator('.branch.open .node.session')).toHaveCount(1);
  // It is named after its first prompt, as a terminal session is.
  await expect(page.locator('.branch.open .node.session .lbl')).toHaveText('Make the export stream');
  await expect(page.locator('.stab')).toHaveCount(1);
  await expect(page.locator('.msg-user .bubble')).toHaveText('Make the export stream');
  await shot(page, 'c2-chat');

  // A permission request: a card above the composer, and the spec asks in Input.
  await say(page, '/ask');
  await expect(page.locator('.perm-card')).toContainText('Claude wants to run a command');
  await expect(page.locator('.perm-card .perm-cmd')).toHaveText('echo hi');
  await expect(page.locator('.node.spec[data-key="SHOP-2"] .why')).toHaveText('asks');
  await shot(page, 'c3-permission');
  await page.locator('.perm-card button.primary').click();
  await expect(page.locator('.perm-card')).toHaveCount(0);
  await waitForText(page, tab, 'Ran it.');
  await expect(page.locator('.tool[data-name="Bash"] .tool-verb')).toHaveText('Ran');
  await expect(page.locator('.node.spec[data-key="SHOP-2"] .why')).not.toHaveText('asks');

  // A question: its options, one answer.
  await say(page, '/question');
  await expect(page.locator('.ask-card')).toContainText('Which export format?');
  await page.locator('.ask-opt', { hasText: 'CSV' }).click();
  await page.locator('.ask-card button.primary').click();
  await waitForText(page, tab, 'You chose CSV.');

  // An edit is one line; it opens to its diff and leads to the changes.
  await say(page, '/edit');
  await waitForText(page, tab, 'rows stream now');
  const edit = page.locator('.tool[data-name="Edit"]');
  await expect(edit.locator('.tool-verb')).toHaveText('Edited');
  await expect(edit.locator('.tool-what')).toHaveText('export.ts');
  await edit.locator('.tool-head').click();
  await expect(edit.locator('.dl.add')).toHaveText('+ const rows = stream(orders);');
  await shot(page, 'c4-edit');
  await edit.locator('button.link', { hasText: 'See it in changes' }).click();
  await expect(page.locator('.doctab.active')).toHaveText(/Changes/);

  // The permission mode is one pill; Shift+Tab switches it as in the terminal.
  await page.locator('.chat:not(.hidden) .composer-pill:not(.ghost)').click();
  await expect(page.locator('.chat:not(.hidden) .composer-pill:not(.ghost)')).toHaveText('Ask first');
  await page.locator('.chat:not(.hidden) .composer-pill:not(.ghost)').click();
  await expect(page.locator('.chat:not(.hidden) .composer-pill:not(.ghost)')).toHaveText('Accept edits');
  await say(page, 'go on');
  await waitForText(page, tab, 'stub got: go on (mode acceptEdits)');

  // Ctrl+D hides the review panel; the chat gets the room.
  await page.locator('.chat:not(.hidden) .chat-scroll').click();
  await page.keyboard.press('Control+d');
  await expect(page.locator('.center')).toHaveClass(/no-review/);
  await shot(page, 'c5-no-review');
  await page.keyboard.press('Control+d');
  await expect(page.locator('.center')).not.toHaveClass(/no-review/);
});
