import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, openSpec, ROOT, termText, tmp, waitForText, type Launched } from './app';

/**
 * COCKPIT-12: a marrow changes itself while it runs, and a bad change never locks me out.
 * MARROW_SHOTS=<folder> saves a screenshot at each step.
 */
let c: Launched;
test.afterEach(async () => c?.close());

const shot = async (page: Page, name: string) => {
  if (process.env.MARROW_SHOTS) await page.screenshot({ path: path.join(process.env.MARROW_SHOTS, `live-${name}.png`) });
};

function birth(): string {
  const home = path.join(tmp('marrow'), 'home');
  // Linked packages: the copy a real birth makes takes a while and tests nothing here.
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'birth.mjs'), home, '--name', 'test-pc', '--no-shortcuts', '--link-packages'], { cwd: ROOT });
  return home;
}
const git = (home: string, ...a: string[]) => execFileSync('git', a, { cwd: path.join(home, 'source'), encoding: 'utf8' }).trim();
function edit(home: string, rel: string, change: (s: string) => string): void {
  const f = path.join(home, 'source', rel);
  const before = readFileSync(f, 'utf8');
  const after = change(before);
  expect(after).not.toBe(before);
  writeFileSync(f, after);
}
const start = (home: string) =>
  launch({
    home,
    items: [{ key: 'K-1', repo: 'shop', title: 'Long spec', phase: 'work', docs: { 'spec.md': `# Spec\n\n${Array.from({ length: 120 }, (_, i) => `Paragraph ${i}.`).join('\n\n')}\n` } }],
  });
const line = (page: Page) => page.locator('#marrow-line');
const button = (page: Page) => page.locator('#new-spec');
const addCss = (css: string) => (s: string) => `${s}\n${css}\n`;

test('LIVE-1..4, HIST-1..3: a window change appears in place while a shell counts, and can be undone', async () => {
  const home = birth();
  expect(git(home, 'remote')).toBe('');
  expect(git(home, 'log', '--format=%s')).toBe('Born as test-pc');
  c = await start(home);
  const { page } = c;
  await expect(page).toHaveTitle('Marrow · test-pc');

  await openSpec(page, 'K-1');
  await page.click('.ov-strip .doc-link:has-text("spec")');
  await expect(page.locator('.pane-content')).toContainText('Paragraph 119.');
  // A shell of this spec that counts.
  const tab = await page.evaluate(async (cwd) => (await (window as any).cockpit.openShell(cwd)).tab as string, path.join(c.projects, 'shop'));
  await page.waitForFunction((t) => (window as any).__cockpit.state.view === t, tab);
  await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
  await page.keyboard.type('1..400 | % { "n=$_;"; Start-Sleep -Milliseconds 100 }');
  await page.keyboard.press('Enter');
  await waitForText(page, tab, 'n=5;');
  await openSpec(page, 'K-1');
  await page.click('.doctab:has-text("spec")');
  await page.locator('.pane-scroll').evaluate((e) => (e.scrollTop = 900));
  await page.evaluate(() => ((window as any).__old = true));

  edit(home, 'src/renderer/styles.css', addCss('#new-spec { outline: 7px solid var(--accent); }'));
  // LIVE-4: typing holds it back.
  await expect(line(page)).toHaveText('Checking a change…');
  await expect(button(page)).toHaveCSS('outline-width', '7px', { timeout: 60_000 });
  await expect(line(page)).toHaveText('Changed just now');
  expect(await page.evaluate(() => (window as any).__old)).toBeUndefined();

  // LIVE-3: where I was.
  await expect(page.locator('#crumb .key')).toHaveText('K-1');
  await expect(page.locator('.doctab.active')).toContainText('spec');
  await expect.poll(() => page.locator('.pane-scroll').evaluate((e) => e.scrollTop)).toBe(900);
  await shot(page, 'swapped');

  // LIVE-2: the shell never stopped, and nothing is missing or there twice.
  const count = async () => [...(await termText(page, tab)).matchAll(/n=(\d+);/g)].map((m) => Number(m[1]));
  const n = (await count()).length;
  await expect.poll(async () => (await count()).length).toBeGreaterThan(n + 5);
  const seen = await count();
  expect(seen).toEqual(seen.map((_, i) => i + 1));

  // HIST: one change, with its diff, and undo.
  await expect.poll(() => git(home, 'log', '--format=%s', '-1')).toBe('Changed styles.css');
  // The shell stays the one I look at through the next swap (the undo).
  await page.locator('.node.session, .node.loose').filter({ hasText: 'shop' }).first().click();
  await page.waitForFunction((t) => (window as any).__cockpit.state.view === t, tab);
  await page.click('#brand');
  await expect(page.locator('.mw-change')).toHaveCount(1);
  await page.locator('.mw-change summary').click();
  await expect(page.locator('.mw-diff')).toContainText('+#new-spec { outline: 7px solid var(--accent); }');
  await shot(page, 'this-marrow');
  await page.locator('.mw-change button:has-text("Undo")').click();
  await expect(button(page)).not.toHaveCSS('outline-width', '7px', { timeout: 60_000 });
  expect(git(home, 'log', '--format=%s', '-1')).toBe('Undo: Changed styles.css');
  await expect.poll(() => page.evaluate(() => (window as any).__cockpit?.state.view)).toBe(tab);
});

test('LIVE-4: typing holds the swap back and loses nothing', async () => {
  const home = birth();
  c = await start(home);
  const { page } = c;
  await openSpec(page, 'K-1');
  const input = page.locator('.composer-input').first();
  await input.focus();
  edit(home, 'src/renderer/styles.css', addCss('#new-spec { outline: 8px solid var(--accent); }'));
  let typed = '';
  const end = Date.now() + 15_000;
  while (Date.now() < end) {
    await page.keyboard.type('abc ');
    typed += 'abc ';
    await page.waitForTimeout(300);
  }
  await expect(button(page)).not.toHaveCSS('outline-width', '8px');
  const swapped = async () => `${await line(page).textContent()} | ${await line(page).getAttribute('title')} | ${await button(page).evaluate((b) => getComputedStyle(b).outlineWidth)}`;
  await expect.poll(swapped, { timeout: 60_000 }).toContain('| 8px');
  await expect(page.locator('.composer-input').first()).toHaveValue(typed);
});

test('LIVE-1, SAFE-1: a type error changes nothing on screen; a window that throws is taken back', async () => {
  const home = birth();
  c = await start(home);
  const { page } = c;
  await page.evaluate(() => ((window as any).__old = true));
  edit(home, 'src/core/live.ts', (s) => `${s}\nexport const wrong: number = 'text';\n`);
  await expect(line(page)).toHaveText('A change is not in', { timeout: 60_000 });
  await expect(line(page)).toHaveAttribute('title', /src\/core\/live\.ts.*error TS2322/);
  expect(await page.evaluate(() => (window as any).__old)).toBe(true);

  edit(home, 'src/core/live.ts', (s) => s.replace("\nexport const wrong: number = 'text';\n", ''));
  await expect(line(page)).toBeHidden({ timeout: 60_000 });
  edit(home, 'src/renderer/renderer.ts', (s) => `${s}\nif (state) throw new Error('broken on purpose');\n`);
  await expect(line(page)).toHaveText('A change is not in', { timeout: 60_000 });
  await expect(line(page)).toHaveAttribute('title', /kept the window from loading/);
  await openSpec(page, 'K-1');
  expect(git(home, 'log', '--format=%s')).toBe('Born as test-pc');
  await shot(page, 'taken-back');
});

test('LIVE-6, SAFE-2, SAFE-3: a main change waits for my restart; one that cannot start costs one start', async () => {
  const home = birth();
  c = await start(home);
  edit(home, 'src/main/main.ts', (s) => s.replace("setToolTip(APP_NAME);", "setToolTip(`${APP_NAME} two`);"));
  await expect(line(c.page)).toHaveText('Restart to finish', { timeout: 60_000 });
  const gone = c.app.waitForEvent('close');
  await line(c.page).click();
  await gone;
  c = await start(home);
  await expect.poll(() => git(home, 'log', '--format=%s', '-1')).toBe('Changed main.ts');
  await expect(line(c.page)).toBeHidden();
  const good = JSON.parse(readFileSync(path.join(home, 'state.json'), 'utf8')).current as string;
  expect(good).not.toBe('born');

  edit(home, 'src/main/main.ts', (s) => `if (process.pid) throw new Error('broken on purpose');\n${s}`);
  await expect(line(c.page)).toHaveText('Restart to finish', { timeout: 60_000 });
  const gone2 = c.app.waitForEvent('close');
  await line(c.page).click();
  await gone2;
  await expect(start(home)).rejects.toThrow();
  c = await start(home);
  await expect(line(c.page)).toHaveText('A change is not in');
  expect(JSON.parse(readFileSync(path.join(home, 'state.json'), 'utf8')).current).toBe(good);
  expect(existsSync(path.join(home, 'boot.log'))).toBe(true);
});
