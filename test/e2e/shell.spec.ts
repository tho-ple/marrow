import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { activeView, launch, openClaudeTab, openSpec, waitForText, type Launched } from './app';

/**
 * The app's shell: Exit asks, keys reach chats, unsent text survives, errors show, zoom and the
 * window come back, find in page. MARROW_SHOTS=<folder> saves a screenshot of each new state.
 */
let c: Launched;
test.afterEach(async () => c?.close());

const shot = async (page: Page, name: string) => {
  if (process.env.MARROW_SHOTS) await page.screenshot({ path: path.join(process.env.MARROW_SHOTS, `c-${name}.png`) });
};
/** The whole window; Playwright's own picture doesn't know about zoom. */
const shotWindow = async (name: string) => {
  if (!process.env.MARROW_SHOTS) return;
  const png = await c.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  writeFileSync(path.join(process.env.MARROW_SHOTS, `c-${name}.png`), Buffer.from(png, 'base64'));
};
const git = (repo: string, ...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const errorLog = () => (existsSync(path.join(c.data, 'errors.log')) ? readFileSync(path.join(c.data, 'errors.log'), 'utf8') : '');
const exit = () => c.app.evaluate(() => void (globalThis as any).__cockpitExit());
const confirm = (page: Page) => page.locator('.modal[aria-label="Exit Marrow?"]');
const chatInput = (page: Page) => page.locator('.chat:not(.hidden) .composer-input');
const highlighted = (page: Page, name = 'find') => page.evaluate((n) => [...((CSS as any).highlights.get(n) ?? [])].map((r: Range) => r.toString()), name);

/** Quits and starts again on the same data folder. */
async function restart(env: Record<string, string> = {}): Promise<Page> {
  const { data, stubLog, projects } = c;
  await c.close();
  c = await launch({ env: { COCKPIT_DATA: data, COCKPIT_STUB_LOG: stubLog, ...env } });
  c.data = data;
  c.projects = projects;
  return c.page;
}

async function chatIn(key: string, prompt: string): Promise<string> {
  const { page } = c;
  await openSpec(page, key);
  await page.locator('.draft .composer-input').fill(prompt);
  await page.locator('.draft .composer-input').press('Enter');
  await expect(page.locator('.chat:not(.hidden)')).toBeVisible();
  const tab = await activeView(page);
  return tab;
}

// ---------- Exit ----------

test('tray Exit asks while sessions run; Cancel keeps them, End all exits; quitting otherwise never asks', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', title: 'Export orders', phase: 'work' }], env: { COCKPIT_CHAT_STUB: '1' } });
  const { page } = c;
  const tab = await chatIn('K-1', '/slow');
  await expect(page.locator('.chat .working')).toBeVisible();
  await page.evaluate((cwd) => (window as any).cockpit.openShell(cwd), c.projects);
  await expect.poll(() => page.evaluate(() => (window as any).__cockpit.state.order.length)).toBe(2);

  // From the tray: the window comes up with the question.
  await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
  await exit();
  await expect(confirm(page)).toContainText('1 Claude session and 1 shell run in Marrow; exiting ends them all. Working now: “/slow”.');
  expect(await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
  // Exit again: still one question.
  await exit();
  await page.waitForTimeout(300);
  await expect(confirm(page)).toHaveCount(1);
  await shot(page, 'exit');
  await confirm(page).locator('button:has-text("Cancel")').click();
  await expect(confirm(page)).toHaveCount(0);
  // Longer than main waits for a sign of life: no native question follows.
  await page.waitForTimeout(3500);
  expect(await page.evaluate((t) => (window as any).cockpit.isRunning(t), tab)).toBe(true);

  await exit();
  const closed = c.app.waitForEvent('close');
  await confirm(page).locator('button:has-text("End all and exit")').click();
  await closed;
});

test('tray Exit with nothing running just exits', async () => {
  c = await launch();
  const closed = c.app.waitForEvent('close');
  await exit().catch(() => {});
  await closed;
});

test('app.quit() does not ask while a session runs', async () => {
  c = await launch({ setup: (_d, projects) => mkdirSync(path.join(projects, 'shop')) });
  await openClaudeTab(c.page, 'shop');
  const closed = c.app.waitForEvent('close');
  await c.app.evaluate(({ app }) => app.quit()).catch(() => {});
  await closed;
});

test('a window that hangs cannot hold Exit up: Windows asks instead', async () => {
  c = await launch({ setup: (_d, projects) => mkdirSync(path.join(projects, 'shop')) });
  await openClaudeTab(c.page, 'shop');
  await c.app.evaluate(({ dialog }) => {
    (dialog as any).showMessageBox = async () => ({ response: 0 });
  });
  // The page is busy for longer than main waits.
  await c.page.evaluate(() => void setTimeout(() => {
    const end = Date.now() + 10_000;
    while (Date.now() < end);
  }, 50));
  await new Promise((r) => setTimeout(r, 500));
  const closed = c.app.waitForEvent('close');
  await exit();
  await closed;
});

// ---------- keys in chats ----------

test('Ctrl+K, Ctrl+B and Ctrl+D work while the chat composer has focus; a terminal keeps them', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work' }], env: { COCKPIT_CHAT_STUB: '1' } });
  const { page } = c;
  await chatIn('K-1', 'hello');
  await chatInput(page).click();
  await page.keyboard.press('Control+b');
  await expect(page.locator('.ide')).toHaveClass(/ex-hidden/);
  await page.keyboard.press('Control+b');
  await expect(page.locator('.ide')).not.toHaveClass(/ex-hidden/);
  await page.keyboard.press('Control+d');
  await expect(page.locator('.center')).toHaveClass(/no-review/);
  await page.keyboard.press('Control+d');
  await page.keyboard.press('Control+k');
  await expect(page.locator('.palette')).toBeVisible();
  await page.keyboard.press('Escape');

  // A terminal: the keys are the program's.
  await page.evaluate((cwd) => (window as any).cockpit.openShell(cwd), c.projects);
  await expect(page.locator('.term:not(.chat):not(.hidden) .xterm')).toBeVisible();
  await page.locator('.term:not(.chat):not(.hidden) .xterm').click();
  for (const k of ['Control+k', 'Control+b', 'Control+f']) await page.keyboard.press(k);
  await page.waitForTimeout(300);
  await expect(page.locator('.palette')).toHaveCount(0);
  await expect(page.locator('.ide')).not.toHaveClass(/ex-hidden/);
  await expect(page.locator('.find')).toBeHidden();
});

// ---------- unsent text ----------

test('unsent text survives a restart: a chat’s, a spec’s first prompt, review comments; sent text does not come back', async () => {
  const env = { COCKPIT_CHAT_STUB: '1' };
  c = await launch({
    items: [
      { key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n\nFirst part.\n' } },
      { key: 'K-2', repo: 'shop', phase: 'work' },
    ],
    env,
  });
  let page = c.page;
  const tab = await chatIn('K-1', 'hello');
  await waitForText(page, tab, 'stub got: hello');
  await chatInput(page).fill('half a thought\nsecond line');
  const session = (await (await page.waitForFunction(() => (window as any).__cockpit.state.board.cards[0]?.session.id)).jsonValue()) as string;
  // A comment, added and one still being typed.
  await page.evaluate(() => {
    const p = (window as any).__cockpit.pane;
    p.addCommentForTest({ kind: 'doc', file: 'spec.md', heading: 'Spec', quote: 'First part.', text: 'Why first?' });
  });
  await page.locator('.tray-list textarea').fill('Why is it first?');
  await openSpec(page, 'K-2');
  await page.locator('.draft .composer-input').fill('A first prompt I have not sent');
  await page.waitForTimeout(500);

  page = await restart(env);
  await openSpec(page, 'K-2');
  await expect(page.locator('.draft .composer-input')).toHaveValue('A first prompt I have not sent');
  await shot(page, 'draft-kept');
  await openSpec(page, 'K-1');
  await expect(page.locator('.tray-list textarea')).toHaveValue('Why is it first?');
  // Nothing started; resuming the session brings its text back.
  expect(await page.evaluate(() => (window as any).__cockpit.state.order.length)).toBe(0);
  await page.evaluate((id) => (window as any).cockpit.resume(id), session);
  await expect(chatInput(page)).toHaveValue('half a thought\nsecond line');

  // Sent: gone for good. So are the comments, sent or cleared.
  await chatInput(page).press('Enter');
  await expect(page.locator('.msg-user .bubble').last()).toContainText('half a thought');
  await page.locator('.tray-head button:has-text("Send")').click();
  await expect(page.locator('.tray-list')).toHaveCount(0);
  await openSpec(page, 'K-2');
  await page.locator('.draft .composer-input').press('Enter');
  await expect(chatInput(page)).toHaveValue('');
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('marrow.draft.')))).toEqual([]);
});

test('a comment being typed comes back at its place; Cancel forgets it', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n\nFirst part.\n' } }] });
  const { page } = c;
  await openSpec(page, 'K-1');
  await page.locator('[data-art=".work/K-1/spec.md"]').click();
  const start = async () => {
    await page.evaluate(() => {
      const p = [...document.querySelectorAll('.pane-content .markdown p')].find((e) => e.textContent?.includes('First part'))!;
      window.getSelection()!.selectAllChildren(p);
      p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await page.click('.sel-btn');
  };
  await start();
  await page.fill('.pane-pop textarea', 'half a comment');
  await page.locator('#crumb').click();
  await expect(page.locator('.pane-pop')).toBeHidden();
  await start();
  await expect(page.locator('.pane-pop textarea')).toHaveValue('half a comment');
  await page.click('.pane-pop button:has-text("Cancel")');
  await start();
  await expect(page.locator('.pane-pop textarea')).toHaveValue('');
});

test('New spec keeps what I typed: a click on the backdrop, a restart; clear and Create forget it', async () => {
  c = await launch({ setup: (_d, projects) => ['shop', 'other'].forEach((x) => mkdirSync(path.join(projects, x))) });
  let page = c.page;
  await page.click('#new-spec');
  await expect(page.locator('.kept-note')).toHaveCount(0);
  await page.fill('.intake-text', 'Orders as CSV, please');
  await page.fill('.intake input[placeholder^="Title"]', 'CSV export');
  await page.locator('.intake .pick-list li[title$="shop"]').click();
  await page.locator('.tpl[data-start="blank"]').click();
  await page.mouse.click(5, 500);
  await expect(page.locator('.intake')).toHaveCount(0);

  const same = async () => {
    await expect(page.locator('.intake-text')).toHaveValue('Orders as CSV, please');
    await expect(page.locator('.intake input[placeholder^="Title"]')).toHaveValue('CSV export');
    await expect(page.locator('.intake .pick-list li.sel')).toContainText('shop');
    await expect(page.locator('.tpl.on')).toHaveAttribute('data-start', 'blank');
    await expect(page.locator('.kept-note')).toContainText('Kept from before.');
  };
  await page.click('#new-spec');
  await same();
  await page.waitForTimeout(400);
  page = await restart();
  await page.click('#new-spec');
  await same();
  await shot(page, 'new-spec-kept');

  // Clear empties it, also for next time.
  await page.locator('.kept-note button').click();
  await expect(page.locator('.intake-text')).toHaveValue('');
  await expect(page.locator('.kept-note')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.click('#new-spec');
  await expect(page.locator('.kept-note')).toHaveCount(0);

  // Create: it is a spec now, not a draft.
  await page.fill('.intake-text', 'Another one');
  await page.fill('.intake input[placeholder^="Folder"]', 'shop');
  await expect(page.locator('.intake .preview')).toContainText('SHOP-1');
  await page.click('.intake button:text-is("Create")');
  await expect(page.locator('.intake')).toHaveCount(0);
  await page.waitForTimeout(500);
  await page.click('#new-spec');
  await expect(page.locator('.intake-text')).toHaveValue('');
  expect(c.prompts()).toEqual([]);
});

test('old drafts are dropped on start', async () => {
  c = await launch();
  await c.page.evaluate(() => {
    localStorage.setItem('marrow.draft.spec.old', JSON.stringify({ at: Date.now() - 100 * 24 * 3600_000, v: 'old' }));
    localStorage.setItem('marrow.draft.spec.new', JSON.stringify({ at: Date.now(), v: 'new' }));
    localStorage.setItem('marrow.draft.spec.bad', '{');
  });
  const page = await restart();
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('marrow.draft.')))).toEqual(['marrow.draft.spec.new']);
});

// ---------- errors ----------

test('errors in main and in the page are logged (message and stack only), shown calmly, with the log a click away', async () => {
  c = await launch();
  const { page } = c;
  await c.app.evaluate(({ shell }) => {
    (shell as any).showItemInFolder = (f: string) => ((globalThis as any).shown = f);
  });
  // An error thrown in main itself, with secrets on it that must not be written.
  await c.app.evaluate(() => void setTimeout(() => {
    throw Object.assign(new Error('main went wrong'), { prompt: 'my secret prompt' });
  }));
  await expect(page.locator('.toast.err')).toContainText('Something went wrong: main went wrong');
  await shot(page, 'error');
  await expect.poll(errorLog).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z main: main went wrong\n\s+at /m);
  expect(errorLog()).not.toContain('secret');
  await page.locator('.toast.err button:has-text("Show log")').click();
  expect(await c.app.evaluate(() => (globalThis as any).shown)).toBe(path.join(c.data, 'errors.log'));

  // A rejected promise there, and one in the page.
  await c.app.evaluate(() => void Promise.reject(new Error('a promise in main')));
  await expect.poll(errorLog).toContain('main: a promise in main');
  // (Started by the page itself: Playwright would report its own rejection to this test.)
  await page.evaluate(() => void setTimeout(() => void Promise.reject(new Error('a promise in the page'))));
  await expect.poll(errorLog).toContain('window: a promise in the page');
  await page.evaluate(() => void setTimeout(() => {
    throw new Error('thrown in the page');
  }));
  await expect.poll(errorLog).toContain('window: thrown in the page');
  await expect(page.locator('.toast.err')).toHaveCount(1);

  // The same error over and over: one entry.
  await c.app.evaluate(() => {
    for (let i = 0; i < 50; i++) setTimeout(() => {
      throw new Error('again and again');
    });
  });
  await expect.poll(errorLog).toContain('again and again');
  await page.waitForTimeout(500);
  expect(errorLog().split('again and again').length - 1).toBe(1);
});

test('a handler that fails rejects to its caller and lands in the log once', async () => {
  c = await launch();
  const { page } = c;
  await c.app.evaluate(({ clipboard }) => {
    (clipboard as any).readText = () => {
      throw new Error('clipboard is busy');
    };
  });
  expect(await page.evaluate(() => (window as any).cockpit.clipboardRead().then(() => 'ok', (e: Error) => e.message))).toContain('clipboard is busy');
  await expect.poll(errorLog).toContain('call clipboardRead: clipboard is busy');
  await expect(page.locator('.toast.err')).toHaveText(/clipboard is busy/);
  // Nobody caught it in the page: still one entry.
  await page.evaluate(() => void (window as any).cockpit.clipboardRead());
  await page.waitForTimeout(500);
  expect(errorLog().split('clipboard is busy').length - 1).toBe(1);
});

test('a crashed window loads again by itself and shows its sessions; a second crash asks', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work' }], env: { COCKPIT_CHAT_STUB: '1' } });
  const { page } = c;
  const chat = await chatIn('K-1', 'hello');
  await waitForText(page, chat, 'stub got: hello');
  await page.evaluate((cwd) => (window as any).cockpit.openShell(cwd), c.projects);
  await expect.poll(() => page.evaluate(() => (window as any).__cockpit.state.order.length)).toBe(2);
  const shell = await activeView(page);
  await page.evaluate((t) => (window as any).cockpit.write(t, "echo ('mar' + 'row-here')\r"), shell);
  await waitForText(page, shell, 'marrow-here', 30_000);

  // Playwright's page is gone after a crash: main looks into the window.
  const inWindow = (code: string) => c.app.evaluate(({ BrowserWindow }, js) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(js), code).catch(() => null);
  const crash = () => c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
  await crash();
  await expect.poll(() => inWindow(`window.__cockpit?.state.order.join()`), { timeout: 20_000 }).toBe(`${shell},${chat}`);
  await expect.poll(() => inWindow(`window.__cockpit.termText('${chat}')`)).toContain('stub got: hello');
  await expect.poll(() => inWindow(`window.__cockpit.termText('${shell}')`)).toContain('marrow-here');
  await expect.poll(() => inWindow(`document.querySelector('.toast.err')?.textContent`)).toContain('Your sessions kept running.');
  expect(await inWindow(`Promise.all(['${shell}', '${chat}'].map((t) => window.cockpit.isRunning(t)))`)).toEqual([true, true]);
  expect(errorLog()).toContain("The window's page ended");
  await shotWindow('crash-reloaded');

  // Right again: not in a loop.
  await c.app.evaluate(({ dialog }) => {
    (dialog as any).showMessageBox = async (o: any) => ((globalThis as any).asked = o.message, { response: 0 });
  });
  await crash();
  await expect.poll(() => c.app.evaluate(() => (globalThis as any).asked)).toContain('crashed again');
  await expect.poll(() => inWindow(`window.__cockpit?.state.order.length`), { timeout: 20_000 }).toBe(2);
});

// ---------- zoom and the window ----------

test('zoom: keys (also in a terminal) and Ctrl+wheel, bounded, terminals refit, kept over a restart', async () => {
  c = await launch({ setup: (_d, projects) => mkdirSync(path.join(projects, 'shop')) });
  let page = c.page;
  const tab = await openClaudeTab(page, 'shop');
  const zoom = () => c.app.evaluate(({ BrowserWindow }) => Math.round(BrowserWindow.getAllWindows()[0].webContents.getZoomFactor() * 100));
  const size = () => page.evaluate((t) => (window as any).__cockpit.termSize(t) as { cols: number; rows: number }, tab);
  // The program in the terminal gets the keys as Chromium does: through the window's own input.
  const key = (keyCode: string, ...modifiers: string[]) =>
    c.app.evaluate(({ BrowserWindow }, [k, m]) => BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({ type: 'keyDown', keyCode: k as string, modifiers: m as any }), [keyCode, modifiers] as const);
  const before = await size();
  await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
  await key('=', 'control');
  await expect.poll(zoom).toBe(110);
  await expect(page.locator('.zoom-chip')).toHaveText('110%');
  await key('=', 'control');
  await key('=', 'control');
  await expect.poll(zoom).toBe(150);
  await expect.poll(async () => (await size()).cols).toBeLessThan(before.cols);
  // The header is still as wide as what the Windows buttons leave, and they are as tall as it.
  await page.waitForTimeout(400);
  const bar = await page.evaluate(() => {
    const nav = (navigator as any).windowControlsOverlay.getTitlebarAreaRect();
    const last = document.querySelector('#open-settings')!.getBoundingClientRect();
    return { area: nav.right, areaH: nav.height, settings: last.right, header: document.querySelector('.bar')!.getBoundingClientRect().height, wide: innerWidth };
  });
  expect(Math.abs(bar.areaH - bar.header)).toBeLessThanOrEqual(1);
  expect(bar.settings).toBeLessThanOrEqual(bar.area);
  expect(bar.area).toBeLessThan(bar.wide);
  await shotWindow('zoom-150');

  for (let i = 0; i < 6; i++) await key('=', 'control');
  await expect.poll(zoom).toBe(200);
  // Ctrl+wheel, over the terminal too.
  await page.locator(`.term[data-tab="${tab}"] .xterm`).hover();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 100);
  await page.keyboard.up('Control');
  await expect.poll(zoom).toBe(175);
  for (let i = 0; i < 14; i++) await key('-', 'control');
  await expect.poll(zoom).toBe(60);
  // More fits on the page, and the terminal uses it.
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeGreaterThan(bar.wide * 2);
  await expect.poll(async () => (await size()).cols).toBeGreaterThan(before.cols);
  await page.waitForTimeout(600);
  await shotWindow('zoom-60');
  await key('=', 'control');
  await expect.poll(zoom).toBe(67);
  page = await restart();
  expect(await zoom()).toBe(67);
  await key('0', 'control');
  await expect.poll(zoom).toBe(100);
});

test('the window comes back where it was, and maximized over its normal place', async () => {
  c = await launch();
  const get = () => c.app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    return { b: w.getNormalBounds(), max: w.isMaximized() };
  });
  // At a scaled display Windows rounds sizes by a few pixels; more than that is not the same place.
  const want = { x: 60, y: 50, width: 1000, height: 640 };
  type B = typeof want;
  const near = (b: B | null) => !!b && b.x === want.x && b.y === want.y && Math.abs(b.width - want.width) <= 8 && Math.abs(b.height - want.height) <= 8;
  const saved = () => (existsSync(path.join(c.data, 'window.json')) ? (JSON.parse(readFileSync(path.join(c.data, 'window.json'), 'utf8')).bounds as B) : null);
  await c.app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0].setBounds(b), want);
  await expect.poll(() => near(saved())).toBe(true);
  const size = saved()!.width;
  // Moved in each of several starts, it keeps its size.
  let page = c.page;
  for (let i = 0; i < 4; i++) {
    await restart();
    page = c.page;
    const now = await get();
    expect([near(now.b), now.max]).toEqual([true, false]);
    // A move that ends where it began: setPosition itself would resize at a scaled display.
    await c.app.evaluate(({ BrowserWindow }) => void BrowserWindow.getAllWindows()[0].emit('move'));
    await page.waitForTimeout(800);
    expect(Math.abs(saved()!.width - size)).toBeLessThanOrEqual(2);
  }

  await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
  await expect.poll(async () => (await get()).max).toBe(true);
  await restart();
  expect([near((await get()).b), (await get()).max]).toEqual([true, true]);
  await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].unmaximize());
  await expect.poll(async () => (await get()).max).toBe(false);
  expect(near((await get()).b)).toBe(true);

  // Its display is gone: it opens on one that is there.
  await c.page.waitForTimeout(700);
  const { data } = c;
  await c.close();
  writeFileSync(path.join(data, 'window.json'), JSON.stringify({ bounds: { x: -30000, y: 9000, width: 900, height: 600 }, maximized: false, zoom: 1 }));
  c = await launch({ env: { COCKPIT_DATA: data } });
  const seen = await c.app.evaluate(({ BrowserWindow, screen }) => {
    const b = BrowserWindow.getAllWindows()[0].getBounds();
    const a = screen.getPrimaryDisplay().workArea;
    return b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height && Math.abs(b.width - 900) <= 8;
  });
  expect(seen).toBe(true);
});

// ---------- find ----------

const SPEC = '# Spec: Export\n\nThe export **stre**ams rows.\nThe first\nline wraps.\n\n<details>\n<summary>More</summary>\n\nHidden streams live here.\n\n</details>\n\n' + 'Filler paragraph.\n\n'.repeat(80) + 'Last streams.\n';

test('find in an artifact: across inline elements, into folded parts, as it changes; the DOM stays as it is', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': SPEC } }] });
  const { page } = c;
  await openSpec(page, 'K-1');
  await page.locator('[data-art=".work/K-1/spec.md"]').click();
  await expect(page.locator('.pane-content')).toContainText('Last streams.');
  await page.locator('.pane-content h1').click();
  const html = await page.locator('.pane-content').innerHTML();
  await page.keyboard.press('Control+f');
  await expect(page.locator('.find')).toBeVisible();
  await page.keyboard.type('STREAMS');
  await expect(page.locator('.find-n')).toHaveText('1 of 3');
  expect(await highlighted(page, 'find-current')).toEqual(['streams']);
  expect(await highlighted(page)).toEqual(['streams', 'streams']);
  expect(await page.locator('.pane-content').innerHTML()).toBe(html);
  await expect(page.locator('.find')).toHaveAttribute('data-area', 'pane');
  await shot(page, 'find-artifact');

  // Next is in a folded part: going there opens it. Then the last one, far down.
  await page.keyboard.press('Enter');
  await expect(page.locator('.find-n')).toHaveText('2 of 3');
  await expect(page.locator('.pane-content details')).toHaveAttribute('open', '');
  await page.keyboard.press('F3');
  await expect(page.locator('.find-n')).toHaveText('3 of 3');
  await expect(page.locator('.pane-content p', { hasText: 'Last streams.' })).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page.locator('.find-n')).toHaveText('1 of 3');
  await page.keyboard.press('Shift+Enter');
  await expect(page.locator('.find-n')).toHaveText('3 of 3');

  // The file changes on disk: the count follows.
  writeFileSync(path.join(c.projects, 'shop', '.work', 'K-1', 'spec.md'), SPEC.replace('Last streams.', 'Last streams streams.'));
  await expect(page.locator('.find-n')).toHaveText('3 of 4');
  await page.locator('.find-q').fill('first line');
  await expect(page.locator('.find-n')).toHaveText('1 of 1');
  await page.locator('.find-q').fill('nowhere');
  await expect(page.locator('.find-n')).toHaveText('No matches');
  await page.keyboard.press('Escape');
  await expect(page.locator('.find')).toBeHidden();
  expect(await highlighted(page)).toEqual([]);
  expect(await page.evaluate(() => document.activeElement?.classList.contains('pane'))).toBe(true);
});

test('find in the changes opens the collapsed file of a match, not while typing', async () => {
  c = await launch({
    items: [{ key: 'K-1', repo: 'shop', phase: 'work' }],
    setup: (_d, projects) => {
      const repo = path.join(projects, 'shop');
      git(repo, 'init', '-q', '-b', 'main');
      git(repo, 'config', 'user.email', 'test@example.invalid');
      git(repo, 'config', 'user.name', 'test');
      writeFileSync(path.join(repo, '.gitignore'), '.work/\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-q', '-m', 'base');
      writeFileSync(path.join(repo, 'a.ts'), 'export const needle = 1;\n');
      writeFileSync(path.join(repo, 'b.ts'), 'export const b = 2;\n// needle again\n');
    },
  });
  const { page } = c;
  await openSpec(page, 'K-1');
  await page.evaluate(() => (window as any).__cockpit.pane.openArtifact('#changes'));
  await expect(page.locator('details.dfile')).toHaveCount(2);
  await page.locator('.diff-bar').click();
  await page.keyboard.press('Control+f');
  await page.keyboard.type('needle');
  await expect(page.locator('.find-n')).toHaveText('1 of 2');
  await expect(page.locator('details.dfile[open]')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(page.locator('.find-n')).toHaveText('1 of 2');
  await expect(page.locator('details.dfile[data-path="a.ts"]')).toHaveAttribute('open', '');
  await expect(page.locator('details.dfile[data-path="b.ts"]')).not.toHaveAttribute('open', '');
  await page.keyboard.press('Enter');
  await expect(page.locator('details.dfile[data-path="b.ts"]')).toHaveAttribute('open', '');
  await shot(page, 'find-changes');
});

test('find in a chat: from the composer, as it streams, into a folded tool call; focus goes back', async () => {
  c = await launch({ items: [{ key: 'K-1', repo: 'shop', phase: 'work', docs: { 'spec.md': '# Spec\n\nrows\n' } }], env: { COCKPIT_CHAT_STUB: '1' } });
  const { page } = c;
  const tab = await chatIn('K-1', '/edit');
  await waitForText(page, tab, 'rows stream now');
  await chatInput(page).fill('rows in the composer are not searched');
  await page.keyboard.press('Control+f');
  await expect(page.locator('.find')).toHaveAttribute('data-area', 'chat');
  await page.keyboard.type('export.ts');
  await expect(page.locator('.find-n')).toHaveText('1 of 2');
  await page.locator('.find-q').fill('const rows');
  await expect(page.locator('.find-n')).toHaveText('1 of 2');
  await expect(page.locator('.tool.open')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(page.locator('.tool.open .dl.del')).toBeVisible();
  await shot(page, 'find-chat');
  // More arrives while the bar is open.
  await page.locator('.find-q').fill('mode default');
  await expect(page.locator('.find-n')).toHaveText('No matches');
  await page.evaluate((t) => (window as any).cockpit.chatSend(t, 'go on'), tab);
  await expect(page.locator('.find-n')).toHaveText('1 of 1');
  await page.locator('.find-q').press('Escape');
  await expect(chatInput(page)).toBeFocused();
  await expect(chatInput(page)).toHaveValue('rows in the composer are not searched');

  // Without the review panel a click there can't have been last: the chat is searched.
  await page.locator('.pane-content').click();
  await page.keyboard.press('Control+d');
  await page.keyboard.press('Control+f');
  await expect(page.locator('.find')).toHaveAttribute('data-area', 'chat');
});
