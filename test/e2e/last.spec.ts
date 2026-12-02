import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { launch, openSpec, waitForText, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());
const tabs = (page: Page) => page.evaluate(() => (window as any).__cockpit.state.order.length as number);
const view = (page: Page) => page.evaluate(() => (window as any).__cockpit.state.view as string);

test('after a restart the open sessions are on offer; nothing starts until I say so (LAST-1)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n' } }, { key: 'K-2', repo: 'tools', phase: 'work', docs: { 'spec.md': '# Spec\n' } }], env: { COCKPIT_CHAT_STUB: '1' } });
  let { page } = c;
  await expect(page.locator('.last-open')).toHaveCount(0);
  for (const k of ['K-1', 'K-2']) {
    await openSpec(page, k);
    await page.locator('.draft .composer-input').fill(`work on ${k}`);
    await page.keyboard.press('Enter');
    await expect(page.locator('.chat:not(.hidden)')).toBeVisible();
    await waitForText(page, await view(page), `stub got: work on ${k}`);
  }
  await page.waitForTimeout(600);
  const { data } = c;
  await c.close();
  c = await launch({ env: { COCKPIT_DATA: data, COCKPIT_CHAT_STUB: '1' } });
  page = c.page;
  await page.setViewportSize({ width: 1500, height: 950 });
  await expect(page.locator('.last-row')).toHaveCount(2);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'q2-last.png') });
  await page.waitForTimeout(1000);
  expect(await tabs(page)).toBe(0);

  await page.locator('.last-row', { hasText: 'work on K-1' }).click();
  await expect(page.locator('#crumb .key')).toHaveText('K-1');
  await page.locator('.chat:not(.hidden) .composer-input').fill('go on');
  await page.keyboard.press('Enter');
  await waitForText(page, await view(page), 'stub got: go on');
  // The resumed one leaves the list, the other stays on offer.
  await expect(page.locator('.last-row')).toHaveCount(1);
  await page.locator('.last-head .icon-btn').click();
  await expect(page.locator('.last-open')).toHaveCount(0);
  expect(await tabs(page)).toBe(1);
});

test('a session I closed myself is not offered again (LAST-1)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n' } }], env: { COCKPIT_CHAT_STUB: '1' }, setup: (d) => mkdirSync(path.join(d, 'x'), { recursive: true }) });
  const { page, data } = c;
  await openSpec(page, 'K-1');
  await page.locator('.draft .composer-input').fill('hello');
  await page.keyboard.press('Enter');
  await waitForText(page, (await page.waitForFunction(() => (window as any).__cockpit.state.view).then((x) => x.jsonValue())) as string, 'stub got: hello');
  await page.locator('.stab-x').click();
  await page.locator('.confirm button.primary').click();
  await expect(page.locator('.stab')).toHaveCount(0);
  await page.waitForTimeout(2500);
  await c.close();
  c = await launch({ env: { COCKPIT_DATA: data, COCKPIT_CHAT_STUB: '1' } });
  await c.page.waitForTimeout(800);
  await expect(c.page.locator('.last-open')).toHaveCount(0);
});

test('a session that finished a turn never stays “working” (status writes)', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n' } }], env: { COCKPIT_CHAT_STUB: '1' } });
  const { page } = c;
  await openSpec(page, 'K-1');
  await page.locator('.draft .composer-input').fill('turn 0');
  await page.keyboard.press('Enter');
  for (let i = 1; i <= 8; i++) {
    await expect.poll(() => page.evaluate(() => (window as any).__cockpit.state.board.items[0].sessions.map((s: any) => s.status))).toEqual(['ready']);
    await page.locator('.chat:not(.hidden) .composer-input').fill(`turn ${i}`);
    await page.keyboard.press('Enter');
    await waitForText(page, await view(page), `stub got: turn ${i}`);
  }
});
