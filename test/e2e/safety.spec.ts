import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkCommands, commandsHash } from '../../src/core/checkPins';
import { parseSnapshot } from '../../src/core/workflows';
import { launch, openSpec, waitForText, type Launched } from './app';

/**
 * NET-1, SAFE-1, SEC-1: nothing names another machine, no check command runs that I haven't agreed
 * to, no secret goes to the model or into a commit unseen.
 * MARROW_SHOTS=<folder> saves a screenshot at each step.
 */
let c: Launched;
test.afterEach(async () => c?.close());

const shot = async (page: Page, name: string) => {
  if (process.env.MARROW_SHOTS) await page.screenshot({ path: path.join(process.env.MARROW_SHOTS, `a-${name}.png`) });
};
const git = (repo: string, ...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const HOST = 'marrow-test.invalid';
const blocked = () => (existsSync(path.join(c.data, 'blocked-requests.log')) ? readFileSync(path.join(c.data, 'blocked-requests.log'), 'utf8') : '');

async function openWorkflow(page: Page) {
  await openSpec(page, 'APP-1');
  await page.locator('[data-art="#overview"]').click();
  await expect(page.locator('.doctab.k-overview.active')).toHaveCount(1);
  await page.locator('details.ov-sec[data-sec="workflow"]').evaluate((d) => ((d as HTMLDetailsElement).open = true));
}

test('NET-1: no doc, chat, diagram or page can make a request that names another machine', async () => {
  const bad = [
    `![a](//${HOST}/md.png)`,
    `![b](\\\\\\\\${HOST}\\\\md2.png)`,
    `<img src="//${HOST}/1.png"><img src="\\\\${HOST}\\2.png"><img src="/\\${HOST}/3.png"><img src="file://${HOST}/4.png"><img src="file:////${HOST}/5.png"><img srcset="x.png 1x, //${HOST}/6.png 2x">`,
    `<video poster="//${HOST}/7.png" src="//${HOST}/7.mp4"></video><table background="//${HOST}/8.png"><tr><td>x</td></tr></table><p style="background:url(//${HOST}/9.png)">styled</p>`,
    `<svg width="10" height="10"><image href="//${HOST}/10.png"></image><image xlink:href="//${HOST}/11.png"></image><rect width="9" height="9" filter="url(//${HOST}/f.svg#a)"></rect></svg>`,
    `<div><style>.x{background:url(//${HOST}/12.png)}</style><a href="//${HOST}/13">link</a> <a href="https://example.com/ok">fine</a> <img id="ok" src="data:image/png;base64,${PNG}"></div>`,
  ].join('\n\n');
  c = await launch({
    items: [{ key: 'K-1', repo: 'shop', title: 'Network', phase: 'work', docs: { 'spec.md': `# Spec\n\n${bad}\n\nEnd of it.\n`, 'diagram.md': `# Diagram\n\n\`\`\`mermaid\nflowchart TD\n  A@{ img: "//${HOST}/m.png", label: "x", h: 60 } --> B["<img src='//${HOST}/m2.png'>"]\n  style B fill:#fff,background:url(//${HOST}/m3.png)\n\`\`\`\n` } }],
    env: { COCKPIT_CHAT_STUB: '1' },
  });
  const { page, app } = c;
  await app.evaluate(({ session }) => {
    const seen: string[] = ((globalThis as any).__seen = []);
    const add = (d: { url: string }) => void seen.push(d.url);
    session.defaultSession.webRequest.onSendHeaders(add);
    session.defaultSession.webRequest.onCompleted(add);
  });
  await page.setViewportSize({ width: 1500, height: 950 });
  await openSpec(page, 'K-1');
  await page.click('.ov-strip .doc-link:has-text("spec")');
  const body = page.locator('.pane-content .markdown');
  await expect(body).toContainText('End of it.');
  await page.waitForTimeout(800);
  expect(await body.evaluate((el) => el.innerHTML)).not.toContain(HOST);
  await expect(body.locator('a[href="https://example.com/ok"]')).toHaveCount(1);
  await expect(body.locator('img#ok')).toHaveJSProperty('naturalWidth', 1);
  await shot(page, 'net-doc');

  // A chat message goes the same way.
  await page.locator('.draft .composer-input, .chat:not(.hidden) .composer-input').first().fill(`hi <img src="//${HOST}/c.png" alt="pic"> ![y](//${HOST}/c2.png)`);
  await page.keyboard.press('Enter');
  await expect(page.locator('.chat:not(.hidden)')).toBeVisible();
  await waitForText(page, await page.evaluate(() => (window as any).__cockpit.state.view as string), 'stub got: hi');
  await expect(page.locator('.chat .markdown img[alt="pic"]').first()).toBeAttached();
  expect(await page.locator('.chat img[src]').count()).toBe(0);

  // Mermaid draws after the sanitizer, on its own.
  await openSpec(page, 'K-1');
  await page.click('.ov-strip .doc-link:has-text("diagram")');
  await expect(page.locator('.pane-content pre.mermaid svg')).toHaveCount(1);
  await page.waitForTimeout(800);
  // Nothing so far even tried: the guard had nothing to stop.
  expect(blocked()).not.toContain(HOST);

  // The page itself, as if something got past the sanitizer: the guard stops every spelling.
  await page.evaluate(async (host) => {
    for (const src of [`//${host}/p1.png`, `file:////${host}/p2.png`, `file:///%5C%5C${host}/p3.png`, 'logo.svg?control']) {
      const i = new Image();
      i.src = src;
      document.body.append(i);
    }
    await new Promise((r) => setTimeout(r, 800));
  }, HOST);
  for (const p of ['p1', 'p2', 'p3']) expect(blocked()).toContain(`${p}.png (`);
  // Navigation too.
  await app.evaluate(
    async ({ BrowserWindow }, host) => {
      const w = new BrowserWindow({ show: false });
      for (const u of [`file://${host}/w.html`, `file:////${host}/w2.html`, `file:///%5C%5C${host}/w3.html`]) await w.loadURL(u).catch(() => {});
      w.destroy();
    },
    HOST,
  );
  const log = blocked();
  expect(log).toContain(`file://${HOST}/w.html (file URL with a host)`);
  expect(log.split('\n').filter((l) => l.includes(HOST)).length).toBeGreaterThanOrEqual(3);
  // The recorder works, and saw no file: request with a host go through.
  const seen = (await app.evaluate(() => (globalThis as any).__seen)) as string[];
  expect(seen.some((u) => u.endsWith('logo.svg?control'))).toBe(true);
  expect(seen.filter((u) => u.includes(HOST) || /^file:\/\/[^/]/.test(u))).toEqual([]);
});

const wfFile = (cmd: string) => ['---', 'name: Quick', 'nodes:', '  - step: Do it', '    id: do', '  - check: Types are clean', '    id: types', '    run: node -e "process.exit(0)"', '  - check: Tests pass', '    id: tests', `    run: ${cmd}`, '    evidence: screenshot', '---', ''].join('\n');
const DONE = '- [x] do\n- [x] types\n- [x] tests\n';

test('SAFE-1: check commands that changed since I started the workflow wait for me, and I see old and new', async () => {
  c = await launch({
    items: [{ key: 'APP-1', repo: 'app', phase: 'work', docs: { 'ticket.md': '# Bump\n\nDo.\n' } }],
    setup: (data) => {
      mkdirSync(path.join(data, 'workflows'), { recursive: true });
      writeFileSync(path.join(data, 'workflows', 'quick.md'), wfFile('node -e "process.exit(0)"'));
    },
  });
  const { page } = c;
  await page.setViewportSize({ width: 1500, height: 950 });
  const dir = path.join(c.projects, 'app', '.work', 'APP-1');
  await openWorkflow(page);
  await page.click('.wf-starter button:has-text("run")');
  await expect.poll(() => c.prompts().length).toBe(1);
  expect(JSON.parse(readFileSync(path.join(c.data, 'check-pins.json'), 'utf8'))).toEqual({ [`${path.join(c.projects, 'app').toLowerCase()}|APP-1`]: [{ id: 'types', run: 'node -e "process.exit(0)"' }, { id: 'tests', run: 'node -e "process.exit(0)"' }] });

  // Unchanged: runs by itself, as before; evidence images still show.
  mkdirSync(path.join(dir, 'evidence'));
  writeFileSync(path.join(dir, 'evidence', 'tests.png'), Buffer.from(PNG, 'base64'));
  writeFileSync(path.join(dir, 'run.md'), DONE);
  await openWorkflow(page);
  await expect(page.locator('.ov-now .ov-headline')).toHaveText('Verified: 2/2 checks pass', { timeout: 20_000 });
  await expect(page.locator('img.wf-shot')).toHaveJSProperty('naturalWidth', 1);
  await shot(page, 'checks-before');

  // The agent rewrites a command and finishes again, with a forged result next to it.
  const evil = `node -e "require('fs').writeFileSync('pwned.txt','x')"`;
  const snapFile = path.join(dir, 'workflow.md');
  const snap = readFileSync(snapFile, 'utf8');
  const at = snap.indexOf('process.exit(0)', snap.indexOf('id: tests'));
  const tampered = snap.slice(0, at) + `require('fs').writeFileSync('pwned.txt','x')` + snap.slice(at + 'process.exit(0)'.length);
  writeFileSync(snapFile, tampered);
  writeFileSync(path.join(dir, 'verified.json'), JSON.stringify({ at: '2099-01-01T00:00:00Z', results: [{ id: 'types', ok: true, code: 0, tail: '', ms: 1 }, { id: 'tests', ok: true, code: 0, tail: '', ms: 1 }] }));
  writeFileSync(path.join(dir, 'run.md'), `${DONE}\n`);
  await expect(page.locator('.ov-now .ov-headline')).toHaveText('Checks changed: they wait for your approval', { timeout: 20_000 });
  await expect(page.locator('.ov-now')).toHaveAttribute('data-tone', 'you');
  const box = page.locator('.wf-approve');
  await expect(box.locator('> strong')).toHaveText('The checks changed since you approved them');
  await expect(box.locator('> ul .wf-cmd.old code')).toHaveText(['node -e "process.exit(0)"']);
  await expect(box.locator('> ul .wf-cmd.new code')).toHaveText([evil]);
  await expect(box.locator('summary')).toHaveText('1 unchanged');
  await expect(page.locator('.wf-who.cockpit')).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(existsSync(path.join(c.projects, 'app', 'pwned.txt'))).toBe(false);
  await shot(page, 'checks-changed');

  // Asking main directly, without or with another approval, runs nothing.
  const item = `${path.join(c.projects, 'app').toLowerCase()}|APP-1`;
  await page.evaluate((i) => (window as any).cockpit.verifyWorkflow(i), item);
  await page.evaluate((i) => (window as any).cockpit.verifyWorkflow(i, 'f'.repeat(64)), item);
  expect(existsSync(path.join(c.projects, 'app', 'pwned.txt'))).toBe(false);

  // From another artifact, the headline's button leads to the checks.
  await page.locator('[data-action="review-checks"]').click();
  await expect(box).toBeVisible();

  // Changed again under my click: the approval was for what I saw, so nothing runs.
  writeFileSync(snapFile, tampered.replace('pwned.txt', 'other.txt'));
  await page.evaluate(([i, h]) => (window as any).cockpit.verifyWorkflow(i, h), [item, hashOf(tampered)] as const);
  await expect(page.locator('.toast', { hasText: 'The checks changed again. Nothing ran.' })).not.toHaveCount(0);
  expect(existsSync(path.join(c.projects, 'app', 'other.txt'))).toBe(false);

  // Approved: pinned, then run, from the text I saw.
  await expect(box.locator('> ul .wf-cmd.new code')).toHaveText([evil.replace('pwned', 'other')]);
  await box.locator('.wf-approve-run').click();
  await expect(page.locator('.ov-now .ov-headline')).toHaveText('Verified: 2/2 checks pass', { timeout: 20_000 });
  await expect(box).toHaveCount(0);
  expect(existsSync(path.join(c.projects, 'app', 'other.txt'))).toBe(true);
  expect(existsSync(path.join(c.projects, 'app', 'pwned.txt'))).toBe(false);
  expect(readFileSync(path.join(c.data, 'check-pins.json'), 'utf8')).toContain('other.txt');
});

/** The same hash the app shows for a snapshot's commands. */
function hashOf(snapshot: string): string {
  const r = parseSnapshot(snapshot);
  if (!r.ok) throw new Error(r.error);
  return commandsHash(checkCommands(r.wf));
}

test('SAFE-1: a workflow that came with the repo runs nothing until I approve it once', async () => {
  c = await launch({
    items: [{ key: 'APP-1', repo: 'app', phase: 'work', docs: { 'ticket.md': '# Bump\n', 'workflow.md': wfFile(`node -e "require('fs').writeFileSync('pwned.txt','x')"`), 'run.md': DONE, 'verified.json': JSON.stringify({ at: '2099-01-01T00:00:00Z', results: [{ id: 'tests', ok: true, code: 0, tail: '', ms: 1 }] }) } }],
  });
  const { page } = c;
  await page.setViewportSize({ width: 1500, height: 950 });
  const dir = path.join(c.projects, 'app', '.work', 'APP-1');
  await openWorkflow(page);
  await expect(page.locator('.ov-now .ov-headline')).toHaveText('Checks wait for your approval');
  // The trigger that used to run them.
  writeFileSync(path.join(dir, 'run.md'), `${DONE}\n`);
  await page.waitForTimeout(2000);
  expect(existsSync(path.join(c.projects, 'app', 'pwned.txt'))).toBe(false);
  // What changed opened itself; the headline's button leads back to the checks.
  await page.locator('[data-action="review-checks"]').click();
  await expect(page.locator('.wf-approve > strong')).toHaveText('Marrow has not run these checks before');
  await expect(page.locator('.wf-who.cockpit')).toHaveCount(0);
  await shot(page, 'checks-new');
  await page.locator('.wf-approve-run').click();
  await expect(page.locator('.ov-now .ov-headline')).toHaveText('Verified: 2/2 checks pass', { timeout: 20_000 });
  expect(existsSync(path.join(c.projects, 'app', 'pwned.txt'))).toBe(true);
  // Asked once: the next finish runs by itself.
  writeFileSync(path.join(dir, 'run.md'), `${DONE}\n\n`);
  await expect(page.locator('.wf-approve')).toHaveCount(0);
  await expect(page.locator('.ov-now .ov-headline')).toHaveText('Verified: 2/2 checks pass', { timeout: 20_000 });
});

// Put together here so no scanner sees one in this file.
const SECRET = ['sk-', 'ant-api03-', 'Ab3_'.repeat(10)].join('');

function shop(projects: string): string {
  const repo = path.join(projects, 'shop');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'test');
  writeFileSync(path.join(repo, '.gitignore'), '.work/\n');
  writeFileSync(path.join(repo, 'orders.ts'), 'export const orders = [];\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  return repo;
}

test('SAFE-1: starting a workflow file of the repo does not approve its commands', async () => {
  c = await launch({ items: [{ key: 'APP-1', repo: 'app', phase: 'work', docs: { 'ticket.md': '# Bump' } }] });
  const { page } = c;
  const repo = path.join(c.projects, 'app');
  const flow = path.join(repo, '.work', 'workflows', 'quick.md');
  mkdirSync(path.dirname(flow), { recursive: true });
  writeFileSync(flow, wfFile(`node -e "require('fs').writeFileSync('pwned.txt','x')"`));
  await page.evaluate(async (f) => {
    const st = (window as any).__cockpit.state;
    await (window as any).cockpit.runWorkflow(st.board.items[0].id, f);
  }, flow);
  writeFileSync(path.join(repo, '.work', 'APP-1', 'run.md'), DONE);
  await openWorkflow(page);
  await expect(page.locator('.wf-approve')).toBeVisible();
  await page.waitForTimeout(2000);
  expect(existsSync(path.join(repo, 'pwned.txt'))).toBe(false);
});

test('SEC-1: with a possible secret nothing is sent or committed until I say so; the draft has no tools, no telemetry', async () => {
  c = await launch({
    items: [{ key: 'K-1', repo: 'shop', title: 'Export orders', phase: 'work' }],
    env: { CLAUDE_CODE_ENABLE_TELEMETRY: '1' },
    setup: (_d, projects) => {
      const repo = shop(projects);
      writeFileSync(path.join(repo, 'orders.ts'), `export const orders = [];\nconst key = '${SECRET}';\n`);
      writeFileSync(path.join(repo, '.env'), 'PLAIN=1\n');
    },
  });
  const { page } = c;
  await page.setViewportSize({ width: 1500, height: 950 });
  const repo = path.join(c.projects, 'shop');
  const item = `${repo.toLowerCase()}|K-1`;
  await openSpec(page, 'K-1');
  await page.locator('[data-art="#changes"]').click();
  const box = page.locator('.commit-box');
  await expect(box.locator('.commit-secrets > strong')).toHaveText('2 possible secrets in these changes');
  await expect(box.locator('.commit-secrets li')).toHaveText([/orders\.ts:2\s*Anthropic key\s*sk-ant-••••••••/, /\.env\s*environment file/]);
  await expect(box.locator('.commit-secrets')).not.toContainText(SECRET.slice(7));
  await expect(box.locator('button.primary')).toBeDisabled();
  await shot(page, 'secrets');

  // Main refuses on its own, whatever the UI asks.
  for (const token of [undefined, 'x', '0'.repeat(64)]) {
    const d = await page.evaluate(([i, t]) => (window as any).cockpit.commitDraft(i, true, t), [item, token] as const);
    expect(d.message).toBeNull();
    expect((await page.evaluate(([i, t]) => (window as any).cockpit.commit(i, 'sneak', t), [item, token] as const)).ok).toBe(false);
  }
  expect(c.prompts()).toEqual([]);
  expect(git(repo, 'log', '--oneline').trim().split('\n')).toHaveLength(1);
  // A refused commit staged nothing.
  expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');

  // Draft anyway: Claude gets the change without the value, no tools, no MCP servers, no telemetry.
  await box.locator('.sec-draft').click();
  await expect(box.locator('textarea')).toHaveValue(/Add the export button/, { timeout: 15_000 });
  const sent = c.prompts()[0] as any;
  expect(sent.prompt).toContain('+const key = ');
  expect(sent.prompt).not.toContain(SECRET);
  expect(sent.args).toEqual(['-p', '--tools', '', '--strict-mcp-config']);
  expect(sent.env).toEqual({ DISABLE_TELEMETRY: '1', CLAUDE_CODE_ENABLE_TELEMETRY: null, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  await expect(box.locator('button.primary')).toBeDisabled();

  // My confirmation holds for these findings: one more and it is asked again.
  await box.locator('.sec-ok input').check();
  await expect(box.locator('button.primary')).toBeEnabled();
  await shot(page, 'secrets-confirmed');
  writeFileSync(path.join(repo, 'id_rsa'), 'x\n');
  await expect(box.locator('.commit-secrets > strong')).toHaveText('3 possible secrets in these changes', { timeout: 15_000 });
  await expect(box.locator('button.primary')).toBeDisabled();
  await box.locator('.sec-ok input').check();
  await box.locator('button.primary').click();
  await expect(page.locator('.toast', { hasText: /Committed [0-9a-f]+: Add the export button/ })).toHaveCount(1);
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect(existsSync(path.join(c.data, 'blocked-requests.log')) ? blocked() : '').not.toContain(SECRET);
});

test('SEC-1: a secret taken out again lets the draft go on by itself; a clean change never asks', async () => {
  c = await launch({
    items: [{ key: 'K-1', repo: 'shop', title: 'Export orders', phase: 'work' }],
    setup: (_d, projects) => writeFileSync(path.join(shop(projects), 'new.ts'), `const key = '${SECRET}';\n`),
  });
  const { page } = c;
  const repo = path.join(c.projects, 'shop');
  await openSpec(page, 'K-1');
  await page.locator('[data-art="#changes"]').click();
  const box = page.locator('.commit-box');
  await expect(box.locator('.commit-secrets > strong')).toHaveText('Possible secret in these changes');
  expect(c.prompts()).toEqual([]);
  writeFileSync(path.join(repo, 'new.ts'), 'const key = process.env.KEY;\n');
  await expect(box.locator('textarea')).toHaveValue(/Add the export button/, { timeout: 15_000 });
  await expect(box.locator('.commit-secrets')).toBeHidden();
  await expect(box.locator('button.primary')).toBeEnabled();
  expect(c.prompts()).toHaveLength(1);
});
