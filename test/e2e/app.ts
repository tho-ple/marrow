import { _electron, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(__dirname, '../..');

export interface ItemFixture {
  key: string;
  repo: string;
  title?: string;
  track?: string;
  phase?: string;
  archived?: boolean;
  docs?: Record<string, string>;
  /** No ticket.md (by default a spec-phase item has one, as after an intake with text). */
  noTicket?: boolean;
}

export interface Launched {
  app: ElectronApplication;
  page: Page;
  data: string;
  projects: string;
  stubLog: string;
  prompts(): Array<{ session: string; prompt: string; ticket: string | null; phase: string | null; cwd: string }>;
  close(): Promise<void>;
}

export function tmp(name: string): string {
  return mkdtempSync(path.join(tmpdir(), `cockpit-e2e-${name}-`));
}

export function writeItem(projects: string, it: ItemFixture): string {
  const repo = path.join(projects, it.repo);
  const dir = path.join(repo, '.work', it.key);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'task.md'),
    `---\nkey: ${it.key}\ntitle: ${it.title ?? `Title of ${it.key}`}\ntrack: ${it.track ?? 'feature'}\nphase: ${it.phase ?? 'spec'}\nrepo: ${repo}\nbranch: main\nbase: main\n---\n\n# Log\n\n- 2026-11-28 · intake\n`,
  );
  // /spec needs ticket text, so a spec-phase item has a ticket unless the test says it has none.
  if ((it.phase ?? 'spec') === 'spec' && !it.noTicket && !it.docs?.['ticket.md']) writeFileSync(path.join(dir, 'ticket.md'), `# ${it.key}: ${it.title ?? `Title of ${it.key}`}\n\nWhat it is about.\n`);
  for (const [f, text] of Object.entries(it.docs ?? {})) writeFileSync(path.join(dir, f), text);
  return repo;
}

export async function launch(o: { items?: ItemFixture[]; env?: Record<string, string>; setup?: (data: string, projects: string) => void } = {}): Promise<Launched> {
  const data = tmp('data');
  const projects = tmp('projects');
  const stubLog = path.join(data, 'stub-prompts.jsonl');
  writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ projectsRoot: projects, notify: false }));
  const items = (o.items ?? []).map((it) => ({
    key: it.key,
    repo: writeItem(projects, it),
    title: it.title ?? `Title of ${it.key}`,
    archivedAt: it.archived ? '2026-11-01T00:00:00Z' : null,
  }));
  writeFileSync(path.join(data, 'items.json'), JSON.stringify({ items }));
  o.setup?.(data, projects);

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.startsWith('COCKPIT_')) env[k] = v;
  Object.assign(env, {
    COCKPIT_DATA: data,
    COCKPIT_CLAUDE: path.join(ROOT, 'test', 'stub-claude.mjs'),
    COCKPIT_HOOK: path.join(ROOT, 'dist', 'cockpit-hook.js'),
    COCKPIT_STUB_LOG: stubLog,
    COCKPIT_NO_LIVENESS: '1',
    // The window works in the background so the PC stays usable; E2E_SHOW=1 shows it to watch a run.
    ...(process.env.E2E_SHOW ? {} : { COCKPIT_E2E_BACKGROUND: '1' }),
    ...o.env,
  });
  const app = await _electron.launch({ args: [ROOT], cwd: ROOT, env });
  const page = await app.firstWindow();
  await page.waitForSelector('.tree-body');
  return {
    app,
    page,
    data,
    projects,
    stubLog,
    prompts: () =>
      existsSync(stubLog)
        ? readFileSync(stubLog, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [],
    close: async () => {
      await app.evaluate(({ app }) => app.quit()).catch(() => {});
      await app.close().catch(() => {});
    },
  };
}

export const termText = (page: Page, tab: string) => page.evaluate((t) => (window as any).__cockpit.termText(t) as string, tab);
export const activeView = (page: Page) => page.evaluate(() => (window as any).__cockpit.state.view as string);

/** A button in the glance above the spec's artifacts (headline action, done, continue…). */
export const glanceButton = (page: Page, text: string) => page.locator('.glance .next-actions button', { hasText: text });
export const tabIds = (page: Page) => page.evaluate(() => [...(window as any).__cockpit.state.order] as string[]);

/** Opens a Claude (stub) tab in a project folder through the folder picker. */
export async function openClaudeTab(page: Page, folder: string, prompt?: string): Promise<string> {
  const before = await tabIds(page);
  await page.click('#new-claude');
  await page.fill('.picker input[type=text]', folder);
  await page.waitForSelector(`.pick-list li[title$="${folder}"]`);
  await page.click('.picker button.primary');
  await page.waitForFunction((n) => (window as any).__cockpit.state.order.length > n, before.length);
  const tab = (await tabIds(page)).find((t) => !before.includes(t))!;
  await waitForText(page, tab, 'stub claude');
  // A session starts without a prompt; a test that needs one types it, as I would.
  if (prompt) {
    await page.locator(`.term[data-tab="${tab}"] .xterm`).click();
    await page.keyboard.type(prompt);
    await page.keyboard.press('Enter');
    await waitForText(page, tab, `stub got: ${prompt}`);
  }
  return tab;
}

export async function waitForText(page: Page, tab: string, text: string, timeout = 15_000): Promise<void> {
  try {
    await page.waitForFunction(([t, s]) => ((window as any).__cockpit.termText(t) as string).includes(s), [tab, text] as const, { timeout });
  } catch (e) {
    // Say what the terminal held, so a CI-only failure can be read from the log.
    const held = await termText(page, tab).catch(() => '(terminal gone)');
    throw new Error(`waitForText: "${text}" not in terminal ${tab} after ${timeout}ms. It held:\n${held}`, { cause: e });
  }
}

/** A spec in the explorer (IDE-1). */
export function card(page: Page, key: string) {
  return page.locator(`.node.spec[data-key="${key}"]`);
}

/** Opens a spec in the middle: its glance, artifacts and sessions. */
export async function openSpec(page: Page, key: string): Promise<void> {
  await card(page, key).click();
  await page.waitForSelector(`.center.mode-item`);
  await page.waitForFunction((k) => document.querySelector('#crumb .key')?.textContent === k, key);
}

/** A spec's sessions in the explorer, or ('') the sessions without a spec. */
export function sessionCards(page: Page, key: string) {
  return key ? page.locator(`.branch:has(> .node.spec[data-key="${key}"]) .node.session`) : page.locator('.node.loose');
}
