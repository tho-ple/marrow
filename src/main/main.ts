import { exec, execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, appendFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, session, shell, Tray } from 'electron';
import { changedLines, docSize, isChangedSinceRead, type ReadState } from '../core/docsPane';
import { branchAhead, commitAll, currentBranch, defaultBase, initRepo, isGitRepo, pendingChanges, repoDiff, repoFiles, addWorktree, worktrees } from '../core/git';
import { featureStrip, featureTitle, parseFeatures, SPECKIT_DIR, SPECKIT_MARKER } from '../core/speckit';
import { cleanDraft, commitPrompt, hashText } from '../core/commit';
import { addRequirements, diffMentions, findSymbolLine, mentionsViaTests, resolvePath } from '../core/coderefs';
import { buildOverview, orderDocs, section } from '../core/overview';
import { buildBrief, gistOf } from '../core/brief';
import { installHook } from '../core/hookFile';
import { HOOK_MARK, hookCommand, statusLineCommand } from '../core/hookInstall';
import { installStatusLine } from '../core/hookFile';
import type { RateLimits } from '../core/limits';
import { summarize } from '../core/usage';
import { UsageScanner } from '../core/usageScan';
import { planIntake } from '../core/intake';
import { nodeFs } from '../core/nodeFs';
import { renderDoc } from '../core/render';
import { assignProcesses, resumeCommand, type ProcInfo } from '../core/sessions';
import { Store } from '../core/store';
import { cockpitMd } from '../core/flow';
import { addCheck, buildStrip, CHECKS_FILE, DEFAULT_STEPS_YAML, headline, parseChecks, parseSteps, STEPS_FILE, toggleCheck, type Headline, type StepDef, type StripStep } from '../core/steps';
import { parseTask } from '../core/task';
import {
  autonomy,
  DEFAULT_WORKFLOW,
  parseRun,
  parseSnapshot,
  parseVerified,
  parseWorkflow,
  RUN_FILE,
  runPrompt,
  serializeWorkflow,
  slug,
  SNAPSHOT_FILE,
  snapshotText,
  tail,
  validate,
  VERIFIED_FILE,
  workflowHeadline,
  workflowStatus,
  WORKFLOWS_DIR,
  type Verified,
  type Workflow,
} from '../core/workflows';
import { watchTree } from '../core/watch';
import { parseTrace, why } from '../core/why';
import type { ChatAnswer, PermissionMode, CommitDraft, DiffScope, DiffView, LimitsView, MainEvent, OpenClaude, OpenedDoc, OverviewView, PaneDoc, RefQuery, ResolvedRef, Settings, TabInfo, WorkflowFile, WorkflowView } from '../shared/api';
import brandTheme from '../../assets/brand/xterm-theme.json';
import { editorCommand, openInEditor } from './editor';
import { claudeCommand, newTabId, pasteAndSubmit, shellCommand, spawnPty, which, type Pty } from './ptys';
import { Chat, chatAvailable, sdkQuery } from './chat';

// NAME-1: the name people see. Internals (data folder, cockpit-cli, COCKPIT_* vars) keep theirs (D1).
const APP_NAME = 'Marrow';
const brand = { background: brandTheme.background, foreground: brandTheme.foreground };

// ---------- data folder ----------

const dataDir = process.env.COCKPIT_DATA ?? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'cockpit');
app.setPath('userData', path.join(dataDir, 'electron'));
const testMode = !!process.env.COCKPIT_DATA;

// ---------- no data leaves my PC ----------

// Chromium's own background traffic stays off; anything that slips through is cancelled below.
for (const s of ['disable-background-networking', 'disable-component-update', 'disable-domain-reliability', 'no-pings', 'disable-sync']) {
  app.commandLine.appendSwitch(s);
}
// Test runs route all Chromium traffic to a local recorder, so a slip would be seen (T35).
if (process.env.COCKPIT_TEST_PROXY) app.commandLine.appendSwitch('proxy-server', process.env.COCKPIT_TEST_PROXY);
app.commandLine.appendSwitch('disable-features', 'SpellcheckService,AutofillServerCommunication,OptimizationHints,MediaRouter,Translate');

const blockedLog = path.join(dataDir, 'blocked-requests.log');
function guardNetwork(): void {
  const ses = session.defaultSession;
  ses.setSpellCheckerEnabled(false);
  ses.webRequest.onBeforeRequest((details, cb) => {
    if (/^(file|devtools|data|blob|chrome-error):/i.test(details.url)) return cb({});
    void appendFile(blockedLog, `${new Date().toISOString()} ${details.method} ${details.url}\n`).catch(() => {});
    cb({ cancel: true });
  });
}

// ---------- single instance, window, tray ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

function showWindow(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// NAME-3: the logo mark, rendered from assets/brand/logo.svg (scripts/brand-icons.mjs); the .ico
// carries every size, so Windows picks the right one for taskbar, title and tray at any scaling.
const appIcon = () => nativeImage.createFromPath(path.join(__dirname, 'icons', 'marrow.ico'));

function createWindow(): void {
  win = new BrowserWindow({
    width: 1500,
    height: 950,
    title: APP_NAME,
    icon: appIcon(),
    backgroundColor: brand.background,
    // CHROME-1 / D4: no native title bar; the top bar is the title bar, Windows' own buttons stay.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: brand.background, symbolColor: brand.foreground, height: 40 },
    show: !process.argv.includes('--hidden'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  const wc = win.webContents;
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      wc.toggleDevTools();
      e.preventDefault();
    }
  });
  // X hides to the tray; Exit in the tray menu quits (ATT-3).
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win?.hide();
    }
  });
  win.on('closed', () => (win = null));
  void win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // For checking the UI without a human: COCKPIT_SCREENSHOT=<png> [COCKPIT_SCREENSHOT_DELAY=ms]
  const shot = process.env.COCKPIT_SCREENSHOT;
  if (shot) {
    wc.once('did-finish-load', () => {
      setTimeout(async () => {
        const image = await wc.capturePage();
        await writeFile(shot, image.toPNG());
        if (!process.env.COCKPIT_SCREENSHOT_KEEP) {
          quitting = true;
          app.quit();
        }
      }, Number(process.env.COCKPIT_SCREENSHOT_DELAY ?? 3500));
    });
  }
}

function createTray(): void {
  tray = new Tray(appIcon());
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open ${APP_NAME}`, click: showWindow },
      { type: 'separator' },
      {
        label: 'Exit',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('click', showWindow);
}

function send(e: MainEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send('event', e);
}

// ---------- settings ----------

const settingsFile = path.join(dataDir, 'settings.json');
let settings: Settings = { projectsRoot: existsSync('C:\\Projekte') ? 'C:\\Projekte' : os.homedir(), notify: false, editor: '', wipLimit: 3 };

async function loadSettings(): Promise<void> {
  try {
    settings = { ...settings, ...JSON.parse(await readFile(settingsFile, 'utf8')) };
  } catch {
    /* defaults */
  }
}
const saveSettings = () => nodeFs.writeFile(settingsFile, JSON.stringify(settings, null, 2));

// ---------- store + terminals ----------

const store = new Store(nodeFs, dataDir);
// Test runs may look at what the store reads and watches (T34).
if (testMode) (globalThis as { __cockpitStore?: Store }).__cockpitStore = store;
const ptys = new Map<string, Pty>();
/** CHAT-1: Claude sessions shown as chats, by tab id. */
const chats = new Map<string, { chat: Chat; title: string; item: string | null }>();

const ownTabs = () => new Set([...[...ptys.values()].filter((p) => p.alive && p.kind === 'claude').map((p) => p.tab), ...[...chats.values()].filter((c) => c.chat.alive).map((c) => c.chat.tab)]);

const claudePath = () => which('claude') ?? 'claude.exe';
const loadQuery = sdkQuery();
/** Chats unless I chose terminals; the e2e tests' stub CLI is a terminal unless they ask for the chat stub. */
const wantsChat = (o: OpenClaude) => !o.terminal && (settings.sessionUi ?? (process.env.COCKPIT_CLAUDE && !process.env.COCKPIT_CHAT_STUB ? 'terminal' : 'chat')) === 'chat' && chatAvailable(claudePath());

function chatInfo(c: { chat: Chat; title: string; item: string | null }): TabInfo {
  return { tab: c.chat.tab, kind: 'claude', title: c.title, cwd: c.chat.cwd, item: c.item, ui: 'chat' };
}

function openChat(o: OpenClaude, focus = true): TabInfo {
  const tab = newTabId();
  const env: Record<string, string> = { COCKPIT_TAB: tab };
  const item = o.item ? store.item(o.item) : undefined;
  if (item) {
    env.COCKPIT_TICKET = item.ref.key;
    env.COCKPIT_PHASE = o.phase ?? item.front.phase;
  }
  const prompt = o.prompt?.trim() || null;
  const i = o.args?.indexOf('--resume') ?? -1;
  const resume = i >= 0 ? (o.args![i + 1] ?? null) : null;
  const title = o.title ?? (prompt ? prompt.split('\n')[0].slice(0, 40) : path.basename(o.cwd) || 'claude');
  const chat = new Chat(
    {
      dataDir,
      claudePath: claudePath(),
      queryFn: loadQuery,
      emit: (t, ev, n) => send({ kind: 'chat', tab: t, ev, n }),
      exited: (t) => {
        send({ kind: 'pty-exit', tab: t, code: 0 });
        setTimeout(() => {
          for (const s of store.liveSessions()) if (s.tab === t) void store.markEnded(s.id);
          chats.delete(t);
          pushBoard();
        }, 1500);
      },
    },
    tab,
    o.cwd,
    env,
    resume,
  );
  const entry = { chat, title, item: o.item ?? null };
  chats.set(tab, entry);
  void chat.start(prompt, 'default').catch((e) => send({ kind: 'toast', text: `Could not start claude: ${(e as Error).message}` }));
  const info = chatInfo(entry);
  send({ kind: 'tab-opened', info, focus });
  pushBoard();
  return info;
}

let boardTimer: NodeJS.Timeout | undefined;
function pushBoard(): void {
  if (boardTimer) return;
  boardTimer = setTimeout(() => {
    boardTimer = undefined;
    // A session started anywhere may run next to work items the board doesn't know yet.
    for (const x of store.liveSessions()) discoverAround(x.cwd);
    const board = store.view(ownTabs());
    send({ kind: 'board', board });
    tray?.setToolTip(board.needsMe > 0 ? `${APP_NAME} · ${board.needsMe} need${board.needsMe === 1 ? 's' : ''} me` : APP_NAME);
    afterBoard();
  }, 40);
}

/** A pending prompt is sent once its tab's session is ready. */
function afterBoard(): void {
  for (const p of ptys.values()) {
    if (!p.alive) continue;
    const s = store.liveSessions().find((x) => x.tab === p.tab);
    if (p.pending && s && s.status === 'ready') {
      const text = p.pending;
      p.pending = null;
      setTimeout(() => pasteAndSubmit(p, text), 300);
    }
  }
}

function tabInfo(p: Pty): TabInfo {
  return { tab: p.tab, kind: p.kind, title: p.title, cwd: p.cwd, item: p.item };
}

function onPtyExit(p: Pty, code: number): void {
  send({ kind: 'pty-exit', tab: p.tab, code });
  // If the hook didn't report SessionEnd (killed), the process being gone closes the step.
  setTimeout(() => {
    for (const s of store.liveSessions()) if (s.tab === p.tab) void store.markEnded(s.id);
    ptys.delete(p.tab);
    pushBoard();
  }, 1500);
}

function openClaude(o: OpenClaude, focus = true): TabInfo {
  if (wantsChat(o)) return openChat(o, focus);
  const { file, pre } = claudeCommand();
  const args = [...pre, ...(o.args ?? [])];
  const prompt = o.prompt?.trim();
  const inline = prompt && !/\n/.test(prompt) && prompt.length < 400;
  if (inline) args.push(prompt);
  const env: Record<string, string> = { COCKPIT_TAB: newTabId() };
  const item = o.item ? store.item(o.item) : undefined;
  if (item) {
    env.COCKPIT_TICKET = item.ref.key;
    env.COCKPIT_PHASE = o.phase ?? item.front.phase;
  }
  const title = o.title ?? (prompt ? prompt.split('\n')[0].slice(0, 40) : path.basename(o.cwd) || 'claude');
  let p: Pty;
  try {
    p = spawnPty({
      kind: 'claude',
      file,
      args,
      cwd: o.cwd,
      env,
      item: o.item ?? null,
      title,
      onData: (d) => send({ kind: 'pty-data', tab: p.tab, data: d }),
      onExit: (code) => onPtyExit(p, code),
    });
  } catch (e) {
    send({ kind: 'toast', text: `Could not start claude: ${(e as Error).message}` });
    throw e;
  }
  if (prompt && !inline) {
    p.pending = prompt;
    // Fallback if no hook reports Ready (hook not installed yet).
    setTimeout(() => {
      if (p.pending && p.alive) {
        const t = p.pending;
        p.pending = null;
        pasteAndSubmit(p, t);
      }
    }, 10_000);
  }
  ptys.set(p.tab, p);
  const info = tabInfo(p);
  send({ kind: 'tab-opened', info, focus });
  pushBoard();
  return info;
}

function openShell(cwd: string, command?: string, item: string | null = null): TabInfo {
  const file = shellCommand();
  const args = ['-NoLogo', ...(command ? ['-NoExit', '-Command', command] : [])];
  let p: Pty;
  p = spawnPty({
    kind: 'shell',
    file,
    args,
    cwd,
    env: {},
    item,
    title: command ? command.slice(0, 30) : `${path.basename(file, '.exe')} · ${path.basename(cwd) || cwd}`,
    onData: (d) => send({ kind: 'pty-data', tab: p.tab, data: d }),
    onExit: (code) => onPtyExit(p, code),
  });
  ptys.set(p.tab, p);
  const info = tabInfo(p);
  send({ kind: 'tab-opened', info, focus: true });
  return info;
}

// ---------- liveness of sessions outside Cockpit (SES-4) ----------

const knownPids = new Map<string, number>();
function claudeProcesses(): Promise<ProcInfo[] | null> {
  return new Promise((resolve) => {
    const ps = "Get-CimInstance Win32_Process -Filter \"Name='claude.exe'\" | ForEach-Object { \"$($_.ProcessId) $($_.CreationDate.ToUniversalTime().ToString('o'))\" }";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 20_000 }, (err, out) => {
      if (err) return resolve(null);
      resolve(
        String(out)
          .split(/\r?\n/)
          .map((l) => l.trim().split(' '))
          .filter((p) => p.length === 2 && Number(p[0]) > 0)
          .map(([pid, t]) => ({ pid: Number(pid), createdAt: Date.parse(t) })),
      );
    });
  });
}

async function checkLiveness(): Promise<void> {
  const own = ownTabs();
  const external = store.liveSessions().filter((s) => !(s.tab && own.has(s.tab)));
  if (external.length === 0) return;
  // Sessions whose tab belonged to this Cockpit run but whose pty is gone are closed.
  const procs = await claudeProcesses();
  if (!procs) return;
  const result = assignProcesses(external, procs, knownPids);
  for (const [id, pid] of result) {
    if (pid === null) {
      knownPids.delete(id);
      await store.markEnded(id);
    } else knownPids.set(id, pid);
  }
}

// ---------- docs pane ----------

const readStateFile = path.join(dataDir, 'read-state.json');
let readState: ReadState = {};
const readStateKey = (abs: string) => abs.toLowerCase();

function itemRepoPath(item: string, rel: unknown): string | null {
  const st = store.item(item);
  if (!st || typeof rel !== 'string') return null;
  // The item's docs live in the repo; code is where the item works (its worktree, if it has one).
  const root = /^\.work[\\/]/.test(rel) ? st.ref.repo : store.folderOf(st);
  const abs = path.resolve(root, rel);
  const back = path.relative(root, abs);
  if (!back || back.startsWith('..') || path.isAbsolute(back)) return null;
  return abs;
}

/** VIEW-1: the item's md files (task.md left out), oldest first, each marked when I haven't read it as it is. */
async function paneDocs(item: string): Promise<PaneDoc[]> {
  return (await itemDocs(item))
    .filter((d) => !/\/task\.md$/i.test(d.rel))
    .map((d) => ({ rel: d.rel, name: d.rel.split('/').pop()!.replace(/\.md$/i, ''), changed: d.changed }));
}

/** VIEW-3: an item is in review while one of its docs is new or changed since I read it. */
async function refreshUnread(item: string): Promise<void> {
  if (!store.item(item)) return;
  store.setUnread(item, (await paneDocs(item)).some((d) => d.changed));
}
const refreshAllUnread = () => Promise.all([...store.items.keys()].map(refreshUnread));

let diffStop: (() => void) | null = null;

/** Repo files for resolving code refs; listed at most every 20 s per repo. */
const fileCache = new Map<string, { at: number; files: Promise<string[]> }>();
function filesOf(repo: string): Promise<string[]> {
  const hit = fileCache.get(repo.toLowerCase());
  if (hit && Date.now() - hit.at < 20_000) return hit.files;
  const files = repoFiles(repo);
  fileCache.set(repo.toLowerCase(), { at: Date.now(), files });
  return files;
}

/** The work item's own docs, relative to the repo, oldest first (task.md included, last if it's newest). */
async function itemDocs(item: string): Promise<Array<{ rel: string; md: string; changed: boolean }>> {
  const st = store.item(item);
  if (!st) return [];
  const dir = path.join(st.ref.repo, '.work', st.ref.key);
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => /\.md$/i.test(n));
  const docs = await Promise.all(
    names.map(async (n) => {
      const abs = path.join(dir, n);
      const md = (await nodeFs.readFile(abs)) ?? '';
      const s = await stat(abs).catch(() => null);
      // Birth time is creation on Windows and macOS; where a file system has none, the change time.
      const created = s ? s.birthtimeMs || s.ctimeMs : 0;
      return { name: n, created, rel: `.work/${st.ref.key}/${n}`, md, changed: isChangedSinceRead(readState, readStateKey(abs), md) };
    }),
  );
  const task = docs.filter((d) => d.name.toLowerCase() === 'task.md');
  return [...(await specKitDocs(item)), ...orderDocs(docs), ...task].map(({ rel, md, changed }) => ({ rel, md, changed }));
}

/** IDE-5: an item opened from spec-kit reads its feature folder (specs/<NNN-name>/) as its docs; we never write there. */
async function specKitDocs(item: string): Promise<Array<{ name: string; rel: string; md: string; changed: boolean }>> {
  const st = store.item(item);
  const dir = st?.front.speckit;
  if (!st || !dir || !/^specs\/[^/\\]+$/.test(dir)) return [];
  const root = path.join(store.folderOf(st), dir);
  const out: Array<{ name: string; rel: string; md: string; changed: boolean }> = [];
  for (const sub of ['', 'checklists']) {
    for (const n of (await readdir(path.join(root, sub)).catch(() => [] as string[])).filter((x) => /\.md$/i.test(x))) {
      const abs = path.join(root, sub, n);
      const md = (await nodeFs.readFile(abs)) ?? '';
      out.push({ name: n, rel: `${dir}/${sub ? `${sub}/` : ''}${n}`, md, changed: isChangedSinceRead(readState, readStateKey(abs), md) });
    }
  }
  return out;
}

/** Spec-kit features in the projects folder that aren't items yet. */
async function specKitFeatures(): Promise<Array<{ repo: string; dir: string; title: string; note: string }>> {
  const root = settings.projectsRoot;
  const repos = new Set<string>();
  for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) if (e.isDirectory() && !e.name.startsWith('.')) repos.add(path.join(root, e.name));
  for (const i of store.registry.items) repos.add(i.repo);
  const taken = new Set([...store.items.values()].map((st) => `${st.ref.repo.toLowerCase()}|${st.front.speckit ?? ''}`));
  const out: Array<{ repo: string; dir: string; title: string; note: string }> = [];
  for (const repo of repos) {
    if (!existsSync(path.join(repo, SPECKIT_MARKER))) continue;
    const names = (await readdir(path.join(repo, SPECKIT_DIR), { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name);
    for (const f of parseFeatures(names)) {
      const dir = `${SPECKIT_DIR}/${f.key}`;
      if (taken.has(`${repo.toLowerCase()}|${dir}`)) continue;
      const spec = await nodeFs.readFile(path.join(repo, dir, 'spec.md'));
      const tasks = await nodeFs.readFile(path.join(repo, dir, 'tasks.md'));
      const strip = featureStrip({ docs: [spec !== null ? { rel: 'spec.md', md: spec, changed: false } : null, tasks !== null ? { rel: 'tasks.md', md: tasks, changed: false } : null].filter((d): d is { rel: string; md: string; changed: boolean } => !!d), working: false });
      const t = strip.find((x) => x.label === 'tasks');
      out.push({ repo, dir, title: featureTitle(f, spec), note: t?.note ? `tasks ${t.note}` : spec ? 'spec written' : 'no spec yet' });
    }
  }
  return out;
}

/** verify.md as I edit it from the overview: what I wrote myself counts as read. */
async function writeChecks(item: string, abs: string, md: string): Promise<void> {
  await writeFile(abs, md);
  readState[readStateKey(abs)] = md;
  await nodeFs.writeFile(readStateFile, JSON.stringify(readState));
  await refreshUnread(item);
}

/** My own steps: <repo>/.work/steps.yaml when it exists, else the data folder's. A broken file shows its error. */
async function ownSteps(repo: string): Promise<{ steps: StepDef[]; error: string | null; file: string }> {
  for (const file of [path.join(repo, '.work', STEPS_FILE), path.join(dataDir, STEPS_FILE)]) {
    const text = await nodeFs.readFile(file);
    if (text === null) continue;
    const r = parseSteps(text);
    return r.ok ? { steps: r.steps, error: null, file } : { steps: [], error: `${path.basename(path.dirname(file))}/${STEPS_FILE}: ${r.error}`, file };
  }
  // Not written yet (first start): the defaults.
  const d = parseSteps(DEFAULT_STEPS_YAML);
  return { steps: d.ok ? d.steps : [], error: null, file: path.join(dataDir, STEPS_FILE) };
}

// ---------- workflows: what has to be done for a kind of task, and what I want to see ----------

const myWorkflows = path.join(dataDir, WORKFLOWS_DIR);
const repoWorkflows = (repo: string) => path.join(repo, '.work', WORKFLOWS_DIR);

async function workflowFiles(repo?: string): Promise<WorkflowFile[]> {
  const out = new Map<string, WorkflowFile>();
  const dirs: Array<[string, WorkflowFile['scope']]> = [[myWorkflows, 'mine']];
  if (repo) dirs.push([repoWorkflows(repo), 'repo']);
  for (const [dir, scope] of dirs) {
    for (const n of (await readdir(dir).catch(() => [] as string[])).filter((x) => /\.md$/i.test(x))) {
      const file = path.join(dir, n);
      const id = n.replace(/\.md$/i, '');
      const r = parseWorkflow((await nodeFs.readFile(file)) ?? '', id);
      out.set(id, { id, file, scope, wf: r.ok ? r.wf : null, error: r.ok ? null : r.error, autonomy: r.ok ? autonomy(r.wf).label : '' });
    }
  }
  return [...out.values()].sort((a, b) => (a.wf?.name ?? a.id).localeCompare(b.wf?.name ?? b.id));
}

/** Only files in a workflows folder Cockpit knows: mine, or a repo's .work/workflows. */
function isWorkflowFile(file: unknown): file is string {
  if (typeof file !== 'string' || !/\.md$/i.test(file)) return false;
  const dir = path.dirname(path.resolve(file));
  if (path.relative(myWorkflows, dir) === '') return true;
  return path.basename(dir) === WORKFLOWS_DIR && path.basename(path.dirname(dir)) === '.work';
}

async function saveWorkflow(o: { file: string | null; scope: 'mine' | 'repo'; repo?: string; wf: Workflow }): Promise<{ ok: boolean; file?: string; error?: string }> {
  const problems = validate(o.wf);
  if (problems.length) return { ok: false, error: problems[0] };
  let file = o.file;
  if (file && !isWorkflowFile(file)) return { ok: false, error: 'Not a workflow file.' };
  if (!file) {
    const dir = o.scope === 'repo' && o.repo ? repoWorkflows(o.repo) : myWorkflows;
    await mkdir(dir, { recursive: true });
    const base = slug(o.wf.name);
    let n = 1;
    file = path.join(dir, `${base}.md`);
    while (existsSync(file)) file = path.join(dir, `${base}-${++n}.md`);
  }
  await writeFile(file, serializeWorkflow(o.wf));
  return { ok: true, file };
}

const itemFile = (st: { ref: { repo: string; key: string } }, name: string) => path.join(st.ref.repo, '.work', st.ref.key, name);

async function runWorkflow(item: string, file: string): Promise<TabInfo | null> {
  const st = store.item(item);
  if (!st || !isWorkflowFile(file)) return null;
  const r = parseWorkflow((await nodeFs.readFile(file)) ?? '', path.basename(file, '.md'));
  if (!r.ok) {
    send({ kind: 'toast', text: `${path.basename(file)}: ${r.error}` });
    return null;
  }
  // A new run starts clean; the last one's log stays next to it.
  const run = itemFile(st, RUN_FILE);
  if (existsSync(run)) await rename(run, itemFile(st, `run-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.log`)).catch(() => {});
  await rm(itemFile(st, VERIFIED_FILE), { force: true });
  await writeFile(itemFile(st, SNAPSHOT_FILE), snapshotText(r.wf, st.ref.key));
  // The workflow says what has to happen: a spec step is in it, or not needed.
  if (st.front.phase === 'spec') await store.moveTo(item, 'work', `workflow ${r.wf.name}`);
  await store.log(item, 'workflow · started', `${r.wf.name} · ${autonomy(r.wf).label}`);
  return openClaude({ cwd: store.folderOf(st), prompt: runPrompt(r.wf, st.ref.key), item, phase: 'work' });
}

const verifying = new Set<string>();

function runCheck(cmd: string, cwd: string): Promise<Omit<Verified, 'id'>> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    exec(cmd, { cwd, windowsHide: true, timeout: 15 * 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, out, errOut) => {
      const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
      resolve({ ok: !err, code, tail: tail(`${out ?? ''}${errOut ? `\n${errOut}` : ''}`), ms: Date.now() - t0 });
    });
  });
}

/** Cockpit's own proof: every check with a command runs again where the item's code is. */
async function verifyWorkflow(item: string): Promise<void> {
  const st = store.item(item);
  if (!st || verifying.has(item)) return;
  const snap = parseSnapshot((await nodeFs.readFile(itemFile(st, SNAPSHOT_FILE))) ?? '');
  if (!snap.ok) return;
  const checks = snap.wf.nodes.filter((n) => n.kind === 'check' && n.run);
  if (!checks.length) return;
  const rel = `.work/${st.ref.key}/${RUN_FILE}`;
  verifying.add(item);
  send({ kind: 'doc', item, rel });
  try {
    const results: Verified[] = [];
    for (const n of checks) results.push({ id: n.id, ...(await runCheck(n.run!, store.folderOf(st))) });
    await writeFile(itemFile(st, VERIFIED_FILE), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
    const pass = results.filter((x) => x.ok).length;
    await store.log(item, 'workflow · verified', `${pass}/${results.length} check commands pass`);
    if (pass < results.length && settings.notify && Notification.isSupported()) new Notification({ title: APP_NAME, body: `${st.ref.key}: a check failed` }).show();
  } finally {
    verifying.delete(item);
    send({ kind: 'doc', item, rel });
  }
}

async function workflowView(item: string, working: boolean): Promise<WorkflowView | null> {
  const st = store.item(item);
  if (!st) return null;
  const text = await nodeFs.readFile(itemFile(st, SNAPSHOT_FILE));
  if (text === null) return null;
  const snap = parseSnapshot(text);
  if (!snap.ok) return null;
  const runAbs = itemFile(st, RUN_FILE);
  const runStat = await stat(runAbs).catch(() => null);
  const evidence = (await readdir(itemFile(st, 'evidence')).catch(() => [] as string[])).map((n) => `.work/${st.ref.key}/evidence/${n}`);
  const status = workflowStatus({
    wf: snap.wf,
    run: parseRun(await nodeFs.readFile(runAbs)),
    verified: parseVerified(await nodeFs.readFile(itemFile(st, VERIFIED_FILE))),
    runChangedAt: runStat ? new Date(runStat.mtimeMs).toISOString() : null,
    evidence,
    working,
  });
  return { ...status, rel: `.work/${st.ref.key}/${SNAPSHOT_FILE}`, verifying: verifying.has(item) };
}

/** Once the agent is through, the checks run again by themselves: automated means I don't press anything. */
async function autoVerify(item: string): Promise<void> {
  const card = store.view(ownTabs()).items.find((c) => c.id === item);
  const working = card?.sessions.some((x) => x.status === 'working') ?? false;
  const v = await workflowView(item, working);
  if (v?.needsVerify && !v.verifying) await verifyWorkflow(item);
}

/** With a workflow, the strip is its nodes: the spec first if there is one, my checklist last. The docs stay in Docs. */
function workflowStrip(base: StripStep[], w: WorkflowView): StripStep[] {
  const spec = base.filter((x) => x.kind === 'spec' && x.rel);
  const checks = base.filter((x) => x.kind === 'checks');
  const nodes: StripStep[] = w.nodes.map((n) => ({ kind: 'wf', id: n.id, label: n.kind === 'gate' ? `⏸ ${n.label}` : n.label, state: n.state, rel: null, changed: false, note: null, run: null }));
  return [...spec, ...nodes, ...checks];
}

function workflowHeadlineFor(w: WorkflowView, sessions: Array<{ status: string }>, phase: string): Headline | null {
  const live = sessions.filter((s) => s.status !== 'ended');
  if (phase === 'done') return null;
  if (live.some((s) => s.status === 'needs-input')) return { tone: 'you', text: 'A session waits for your input', action: 'go-to-session' };
  if (w.verifying) return { tone: 'busy', text: 'Verifying the checks…', action: null };
  const h = workflowHeadline(w, live.some((s) => s.status === 'working'));
  const action: Headline['action'] = h.tone === 'done' ? null : live.length ? 'go-to-session' : h.tone === 'busy' ? null : 'start-session';
  return { tone: h.tone, text: h.text, action };
}

async function overview(item: string): Promise<OverviewView | null> {
  const st = store.item(item);
  if (!st) return null;
  const docs = await itemDocs(item);
  const o = buildOverview(st.md);
  const handoffDoc = docs.find((d) => /\/handoff\.md$/i.test(d.rel));
  const html = (md: string | null) => (md ? renderDoc(md).html : null);
  const card = store.view(ownTabs()).items.find((c) => c.id === item);
  const brief = buildBrief(docs.map((d) => ({ name: d.rel.split('/').pop()!, md: d.md })));
  const own = await ownSteps(st.ref.repo);
  const checksDoc = docs.find((d) => d.rel.split('/').pop()!.toLowerCase() === CHECKS_FILE);
  const checks = checksDoc ? parseChecks(checksDoc.md) : [];
  const sessions = card?.sessions ?? [];
  const named = docs.filter((d) => !/\/task\.md$/i.test(d.rel));
  const hasSpec = named.some((d) => /\/spec\.md$/i.test(d.rel));
  const working = sessions.some((x) => x.status === 'working');
  const workflow = await workflowView(item, working);
  const plain = () => headline({ phase: st.front.phase, hasSpec, hasTicket: card?.hasTicket ?? true, sessions, unread: named.some((d) => d.changed && !/\/verify\.md$/i.test(d.rel)), logWaits: o.waiting });
  return {
    ...o,
    front: { ...o.front, ...st.front },
    repo: st.ref.repo,
    next: card?.next ?? null,
    handoff: handoffDoc ? { rel: handoffDoc.rel, next: html(section(handoffDoc.md, /^next\b/i)), open: html(section(handoffDoc.md, /^open questions?\b/i)) } : null,
    docs: docs.map((d) => d.rel),
    brief: {
      source: brief.source,
      rel: brief.file ? `.work/${st.ref.key}/${brief.file}` : null,
      summaryHtml: html(brief.summary),
      criteriaHtml: brief.criteria.length ? html(brief.criteria.map((c) => `- ${c}`).join('\n')) : null,
      requirements: brief.requirements,
    },
    gists: named.map((d) => ({ rel: d.rel, ...gistOf(d.rel.split('/').pop()!, d.md) })),
    // A workflow replaces my own steps: it says what has to happen.
    strip: workflow
      ? workflowStrip(buildStrip({ phase: st.front.phase, key: st.ref.key, docs: named, own: [], checks, working }), workflow)
      : st.front.speckit
        ? [
            ...featureStrip({ docs: named.filter((d) => d.rel.startsWith(`${st.front.speckit}/`)).map((d) => ({ rel: d.rel.slice(st.front.speckit.length + 1), md: d.md, changed: d.changed })), working }).map((x) => ({ ...x, rel: x.rel ? `${st.front.speckit}/${x.rel}` : null })),
            ...buildStrip({ phase: st.front.phase, key: st.ref.key, docs: named.filter((d) => d.rel.startsWith('.work/')), own: own.steps, checks, working }).filter((x) => x.kind !== 'spec'),
          ]
        : buildStrip({ phase: st.front.phase, key: st.ref.key, docs: named, own: own.steps, checks, working }),
    headline: (workflow && workflowHeadlineFor(workflow, sessions, st.front.phase)) || plain(),
    checks,
    stepsError: own.error,
    stepsFile: own.file,
    workflow,
  };
}

// ---------- usage: plan limits + where tokens went ----------

// Limits come from Cockpit's status line (the hook with --statusline), which Claude runs locally.
const limitsFile = path.join(dataDir, 'rate-limits.json');
let limitsView: LimitsView = { limits: null, statusLine: 'off' };
async function loadLimits(): Promise<void> {
  let limits: RateLimits | null = null;
  try {
    limits = JSON.parse((await nodeFs.readFile(limitsFile)) ?? 'null');
  } catch {
    /* half written or missing: keep the last */
    return;
  }
  if (JSON.stringify(limits) === JSON.stringify(limitsView.limits)) return;
  limitsView = { ...limitsView, limits };
  send({ kind: 'limits', view: limitsView });
}

// Test runs read no real transcripts unless they bring their own.
const claudeProjects =
  process.env.COCKPIT_CLAUDE_PROJECTS ??
  (testMode ? path.join(dataDir, 'claude-projects') : path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'projects'));
const usageScanner = new UsageScanner(claudeProjects);

// ---------- hook install ----------

/**
 * Agents call `node "<data>/cockpit-cli.js" …` for context, log and the spec check, and know
 * Cockpit through `@<data>/cockpit.md` in their CLAUDE.md (NOTE-1). Both are Cockpit's own
 * files, refreshed on every start, so an update reaches every agent.
 */
async function installCli(): Promise<void> {
  try {
    await copyFile(path.join(__dirname, 'cockpit-cli.js'), path.join(dataDir, 'cockpit-cli.js'));
    const md = await readFile(path.join(__dirname, 'cockpit.md'), 'utf8');
    await writeFile(path.join(dataDir, 'cockpit.md'), cockpitMd(md, dataDir));
    // My own steps start from the defaults; after that the file is mine.
    if (!existsSync(path.join(dataDir, STEPS_FILE))) await writeFile(path.join(dataDir, STEPS_FILE), DEFAULT_STEPS_YAML);
    // …and so does the first workflow.
    if (!existsSync(myWorkflows)) {
      await mkdir(myWorkflows, { recursive: true });
      await writeFile(path.join(myWorkflows, 'dependency-update.md'), DEFAULT_WORKFLOW);
    }
  } catch {
    /* not built (dev without build) */
  }
}

async function setupHook(): Promise<void> {
  void installCli();
  if (process.env.COCKPIT_NO_HOOK_INSTALL) return;
  // A test run (own data folder) only installs into a settings file it was given.
  if (testMode && !process.env.COCKPIT_CLAUDE_SETTINGS) return;
  const src = path.join(__dirname, `${HOOK_MARK}.js`);
  const dst = path.join(dataDir, `${HOOK_MARK}.js`);
  try {
    await copyFile(src, dst);
  } catch {
    return;
  }
  const node = which('node');
  if (!node) {
    send({ kind: 'toast', text: 'Node.js not found on PATH: session status needs it for the hook.' });
    return;
  }
  const settingsPath = process.env.COCKPIT_CLAUDE_SETTINGS ?? path.join(os.homedir(), '.claude', 'settings.json');
  const r = await installHook(settingsPath, hookCommand(node, dst));
  if (r === 'unreadable') send({ kind: 'toast', text: `${settingsPath} isn't valid JSON, so the hook wasn't added.` });
  limitsView = { ...limitsView, statusLine: await installStatusLine(settingsPath, statusLineCommand(node, dst)) };
  send({ kind: 'limits', view: limitsView });
}

// ---------- IPC ----------

function handle(name: string, fn: (...args: any[]) => unknown): void {
  ipcMain.handle(name, async (_e, ...args) => {
    await ready;
    return fn(...args);
  });
}

function registerIpc(): void {
  handle('board', () => store.view(ownTabs()));
  handle('settings', () => settings);
  handle('limits', () => limitsView);
  handle('usage', async () => ({ ...limitsView, summary: summarize(await usageScanner.scan(), Date.now()) }));
  handle('setSettings', async (s: Partial<Settings>) => {
    settings = { ...settings, ...s };
    await saveSettings();
    return settings;
  });
  handle('projects', async (filter?: string) => {
    const root = settings.projectsRoot;
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    const f = (filter ?? '').toLowerCase();
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name.toLowerCase().includes(f))
      .map((e) => ({ name: e.name, path: path.join(root, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  handle('openClaude', (o: OpenClaude) => {
    // A new session in a folder with an active work item joins it, unless I said none (item: null).
    const item = o.item === undefined ? store.itemIn(o.cwd) : o.item;
    return openClaude({ ...o, item });
  });
  handle('itemIn', (folder: string) => store.itemIn(folder));
  handle('ownWorktree', (item: string) => ownWorktree(item));
  handle('openShell', (cwd: string) => openShell(cwd));
  ipcMain.on('write', (_e, tab: string, data: string) => {
    const p = ptys.get(tab);
    if (p?.alive) p.proc.write(data);
  });
  ipcMain.on('resize', (_e, tab: string, cols: number, rows: number) => {
    const p = ptys.get(tab);
    if (p?.alive && cols > 0 && rows > 0) p.proc.resize(Math.floor(cols), Math.floor(rows));
  });
  handle('isRunning', (tab: string) => ptys.get(tab)?.alive ?? chats.get(tab)?.chat.alive ?? false);
  handle('chatLog', (tab: string) => {
    const c = chats.get(tab)?.chat;
    return c ? { from: c.seq - c.log.length, events: c.log } : { from: 0, events: [] };
  });
  handle('chatSend', (tab: string, text: string) => chats.get(tab)?.chat.send(String(text ?? '')));
  handle('chatInterrupt', (tab: string) => chats.get(tab)?.chat.interrupt());
  handle('chatAnswer', (tab: string, req: string, a: ChatAnswer) => chats.get(tab)?.chat.answer(req, a));
  handle('chatMode', (tab: string, mode: PermissionMode) => chats.get(tab)?.chat.setMode(mode));
  handle('chatToTerminal', async (tab: string) => {
    const c = chats.get(tab);
    const id = c?.chat.sessionId;
    if (!c || !id) return null;
    c.chat.close();
    await new Promise((r) => setTimeout(r, 400));
    return openClaude({ cwd: c.chat.cwd, args: ['--resume', id], item: c.item, title: c.title, terminal: true });
  });
  handle('closeTab', (tab: string) => {
    const c = chats.get(tab);
    if (c) {
      if (c.chat.alive) c.chat.close();
      else chats.delete(tab);
      return;
    }
    const p = ptys.get(tab);
    if (p?.alive) p.proc.kill();
    else if (p) ptys.delete(tab);
  });
  handle('sendPrompt', (tab: string, text: string) => {
    const c = chats.get(tab);
    if (c?.chat.alive) return c.chat.send(text);
    const p = ptys.get(tab);
    if (p?.alive) pasteAndSubmit(p, text);
  });
  handle('tabs', () => [...[...ptys.values()].filter((p) => p.alive).map(tabInfo), ...[...chats.values()].filter((c) => c.chat.alive).map(chatInfo)]);
  handle('resume', async (id: string) => {
    const s = await store.findSession(id);
    if (!s) return null;
    const { args, cwd } = resumeCommand(s);
    const item = store.itemOfSession(s);
    return openClaude({ cwd, args, item, phase: s.phase, title: `↻ ${s.firstPrompt ?? id.slice(0, 8)}` });
  });

  handle('startStep', (item: string, prompt?: string) => {
    const st = store.item(item);
    if (!st) return null;
    const v = store.view(ownTabs()).items.find((c) => c.id === item);
    // FLOW-1: /spec <KEY>; FLOW-2: a plain prompt, no skill.
    // TICK-1: no ticket text, no /spec: a call without a prompt starts nothing.
    if (!prompt && v?.next?.kind === 'ticket') return null;
    const cmd = prompt ?? (v?.next && (v.next.kind === 'skill' || v.next.kind === 'prompt') ? v.next.command : undefined);
    return openClaude({ cwd: store.folderOf(st), prompt: cmd, item, phase: st.front.phase });
  });
  // TICK-2: create ticket.md if it isn't there and open it; the watcher sees the text arrive.
  handle('addTicket', async (item: string) => {
    const st = store.item(item);
    if (!st) return;
    const abs = path.join(st.ref.repo, '.work', st.ref.key, 'ticket.md');
    if (!existsSync(abs)) await writeFile(abs, '');
    await openInEditor(settings.editor ?? '', abs, null, (f) => void shell.openPath(f));
  });
  handle('phaseDone', (item: string, note?: string) => store.phaseDone(item, note));
  // COCKPIT-7: my own steps run only when I press them.
  handle('runStep', async (item: string, id: string) => {
    const st = store.item(item);
    if (!st) return null;
    const step = (await ownSteps(st.ref.repo)).steps.find((s) => s.id === id);
    if (!step) return null;
    await store.log(item, `${step.id} · started`);
    return openClaude({ cwd: store.folderOf(st), prompt: step.run.replace(/\{KEY\}/g, st.ref.key), item, phase: st.front.phase });
  });
  handle('addCheck', async (item: string, text: string) => {
    const abs = itemRepoPath(item, `.work/${store.item(item)?.ref.key}/${CHECKS_FILE}`);
    if (!abs) return;
    await writeChecks(item, abs, addCheck(await nodeFs.readFile(abs), String(text ?? '')));
  });
  handle('toggleCheck', async (item: string, line: number, done: boolean) => {
    const abs = itemRepoPath(item, `.work/${store.item(item)?.ref.key}/${CHECKS_FILE}`);
    const md = abs ? await nodeFs.readFile(abs) : null;
    if (abs && md !== null) await writeChecks(item, abs, toggleCheck(md, Number(line), !!done));
  });
  handle('workflows', (repo?: string) => workflowFiles(typeof repo === 'string' ? repo : undefined));
  handle('saveWorkflow', (o: { file: string | null; scope: 'mine' | 'repo'; repo?: string; wf: Workflow }) => saveWorkflow(o));
  handle('deleteWorkflow', async (file: string) => {
    if (!isWorkflowFile(file)) return false;
    await rm(file, { force: true });
    return true;
  });
  handle('runWorkflow', (item: string, file: string) => runWorkflow(item, file));
  handle('verifyWorkflow', (item: string) => verifyWorkflow(item));
  handle('editSteps', async (item: string) => {
    const st = store.item(item);
    const file = (await ownSteps(st?.ref.repo ?? dataDir)).file;
    if (!existsSync(file)) await writeFile(file, DEFAULT_STEPS_YAML);
    await shell.openPath(file);
  });
  handle('moveTo', (item: string, phase: string, note?: string) => store.moveTo(item, phase, note));
  handle('moveCard', (card: string, lane) => store.moveCard(card, lane));
  handle('attach', (s: string, item: string) => store.attach(s, item));
  handle('detach', (s: string) => store.detach(s));
  handle('rename', (s: string, name: string) => store.rename(s, name));
  handle('archive', (item: string) => store.archive(item));
  handle('cancel', (item: string, note?: string) => store.cancel(item, note));
  handle('restore', (item: string) => store.restore(item));
  handle('parkedDone', (item: string) => store.parkedDone(item));
  handle('archiveView', () => store.archiveView());
  handle('detail', (item: string) => store.detail(item));
  handle('continueItem', (item: string) => {
    const st = store.item(item);
    if (!st) return null;
    return openClaude({ cwd: store.folderOf(st), prompt: `/continue ${st.ref.key}`, item, phase: st.front.phase });
  });
  handle('previewIntake', async (repo: string, text: string, title: string) => {
    if (!repo) return null;
    const p = planIntake(text ?? '', title ?? '', path.basename(repo), await store.keysIn(repo));
    return { key: p.key, title: p.title, fromJira: p.fromJira };
  });
  handle('intake', async (o: { text: string; title: string; repo: string; gitignore: boolean }) => {
    if (!path.isAbsolute(o.repo ?? '')) return { ok: false, error: 'Choose a folder: an existing repo, or a new name.' };
    if (!existsSync(o.repo)) {
      const made = await initRepo(o.repo);
      if (!made.ok) return { ok: false, error: made.error };
    }
    const branch = (await currentBranch(o.repo)) ?? 'main';
    const base = await defaultBase(o.repo);
    const r = await store.intake({ ...o, branch, base });
    if (r.ok && o.gitignore && (await isGitRepo(o.repo))) {
      const gi = path.join(o.repo, '.gitignore');
      const cur = (await nodeFs.readFile(gi)) ?? '';
      if (!/^\/?\.work\/?\s*$/m.test(cur)) await appendFile(gi, `${cur && !cur.endsWith('\n') ? '\n' : ''}# Marrow work item files\n.work/\n`);
    }
    return r;
  });
  handle('discover', () => discoverItems());
  handle('specKitFeatures', () => specKitFeatures());
  // IDE-5: a spec-kit feature becomes an item that reads specs/<dir>/; its spec is already written.
  handle('openSpecKit', async (repo: string, dir: string) => {
    const f = (await specKitFeatures()).find((x) => x.repo.toLowerCase() === String(repo).toLowerCase() && x.dir === dir);
    if (!f) return { ok: false, error: 'That feature is gone or already open.' };
    const branch = (await currentBranch(repo)) ?? 'main';
    const base = await defaultBase(repo);
    const r = await store.intake({ text: `Spec-kit feature in \`${dir}/\`: its spec.md, plan.md and tasks.md are the source. Read them there.`, title: f.title, repo, branch, base });
    if (!r.ok) return r;
    await store.setFrontOf(r.item, { speckit: dir, phase: 'work' });
    return r;
  });
  handle('logNote', async (item: string, text: string) => {
    const st = store.item(item);
    if (st && text.trim()) await store.log(item, `${st.front.phase} · note`, text);
  });
  handle('clipboardRead', () => clipboard.readText());
  handle('clipboardWrite', (text: string) => clipboard.writeText(String(text)));

  handle('paneDocs', (item: string) => paneDocs(item));
  handle('readDoc', async (item: string, rel: string): Promise<OpenedDoc | null> => {
    const abs = itemRepoPath(item, rel);
    if (!abs || !/\.md$/i.test(abs)) return null;
    const src = await nodeFs.readFile(abs);
    if (src === null) return null;
    const before = readState[readStateKey(abs)];
    const lines = before !== undefined && before !== src ? [...changedLines(before, src)] : [];
    return { rel, ...renderDoc(src, { lines: true }), changedLines: lines, hadRead: before !== undefined, size: docSize(src) };
  });
  handle('markRead', async (item: string, rel: string) => {
    const abs = itemRepoPath(item, rel);
    if (!abs) return;
    const src = await nodeFs.readFile(abs);
    if (src === null) return;
    readState[readStateKey(abs)] = src;
    await nodeFs.writeFile(readStateFile, JSON.stringify(readState));
    await refreshUnread(item);
  });
  handle('why', async (item: string, rel: string, line: string, section: string | null) => {
    const st = store.item(item);
    if (!st) return null;
    const dir = path.join(st.ref.repo, '.work', st.ref.key);
    const [spec, plan, ticket] = await Promise.all(['spec.md', 'testplan.md', 'ticket.md'].map(async (f) => (await nodeFs.readFile(path.join(dir, f))) ?? ''));
    const doc = /testplan\.md$/i.test(rel) ? 'testplan' : 'spec';
    return why(parseTrace(spec, plan, ticket), doc, line, section);
  });
  handle('commitDraft', (item: string, redraft?: boolean) => draftCommit(item, redraft === true));
  handle('commit', async (item: string, message: string) => {
    const st = store.item(item);
    if (!st) return { ok: false, error: 'Unknown work item.' };
    const r = await commitAll(store.folderOf(st), String(message ?? ''));
    if (r.ok) {
      drafts.delete(item);
      await store.log(item, `${st.front.phase} · commit`, `${r.hash} ${String(message).split('\n')[0]}`);
      send({ kind: 'diff-changed', item });
      pushBoard();
    }
    return r;
  });
  handle('diff', async (item: string, want?: DiffScope): Promise<DiffView> => {
    const st = store.item(item);
    if (!st) return { files: [], note: 'Unknown work item.', base: '', ahead: 0, mentions: {}, scope: 'branch', pending: 0 };
    const base = st.front.base || 'main';
    const pending = (await pendingChanges(store.folderOf(st))).files.length;
    // Something to commit: show what the commit would take, unless I asked for the whole branch.
    const scope: DiffScope = want ?? (pending > 0 ? 'next' : 'branch');
    const d = await repoDiff(store.folderOf(st), scope === 'next' ? 'HEAD' : base);
    // The work item's own docs are what the diff is read against, not part of it.
    const files = d.files.filter((f) => !/^\.work\//.test(f.path));
    const [docs, all] = await Promise.all([itemDocs(item), filesOf(store.folderOf(st))]);
    const every = [...new Set([...all, ...files.map((f) => f.path)])];
    const changed = files.map((f) => f.path);
    const found = diffMentions(docs, every, changed);
    // Files no doc names, but a test that the docs name covers them.
    const testText = new Map<string, string | null>();
    await Promise.all([...found.keys()].map(async (t) => testText.set(t, await nodeFs.readFile(path.join(store.folderOf(st), t)))));
    mentionsViaTests(found, changed, every, (t) => testText.get(t) ?? null);
    const doc = (name: string) => docs.find((x) => x.rel.toLowerCase().endsWith(`/${name}`))?.md ?? '';
    addRequirements(found, parseTrace(doc('spec.md'), doc('testplan.md'), doc('ticket.md')));
    const mentions = Object.fromEntries(found);
    const ahead = scope === 'next' ? await branchAhead(store.folderOf(st), base) : d.ahead;
    return { files, note: d.note, base, ahead, mentions, scope, pending };
  });
  handle('overview', (item: string) => overview(item));
  handle('resolveRefs', async (item: string, refs: RefQuery[]): Promise<Array<ResolvedRef | null>> => {
    const st = store.item(item);
    if (!st || !Array.isArray(refs)) return [];
    const files = await filesOf(store.folderOf(st));
    const contents = new Map<string, Promise<string | null>>();
    return Promise.all(
      refs.slice(0, 2000).map(async (r) => {
        const rel = resolvePath(String(r.path), files);
        if (!rel) return null;
        let line = typeof r.line === 'number' ? r.line : null;
        if (line === null && r.symbol) {
          if (!contents.has(rel)) contents.set(rel, nodeFs.readFile(path.join(store.folderOf(st), rel)));
          const text = await contents.get(rel)!;
          line = text ? findSymbolLine(text, String(r.symbol)) : null;
        }
        return { rel, line };
      }),
    );
  });
  handle('openInEditor', async (item: string, rel: string, line: number | null) => {
    const abs = itemRepoPath(item, rel);
    if (!abs) return;
    await openInEditor(settings.editor ?? '', abs, typeof line === 'number' && line > 0 ? line : null, (f) => void shell.openPath(f));
  });
  handle('editorName', () => {
    const e = editorCommand(settings.editor ?? '');
    return e ? path.basename(e).replace(/(64)?\.(exe|cmd|bat)$/i, '') : null;
  });
  ipcMain.on('watchDiff', (_e, item: string | null) => {
    diffStop?.();
    diffStop = null;
    const st = item ? store.item(item) : undefined;
    if (!st || !item) return;
    // Watched only while the diff is open (cost grows with what's active).
    diffStop = watchTree(store.folderOf(st), () => send({ kind: 'diff-changed', item }), 400);
  });
  handle('openExternal', async (url: string) => {
    if (typeof url === 'string' && /^(https?:|mailto:)/i.test(url)) await shell.openExternal(url);
  });
  handle('showFile', (item: string, rel: string) => {
    const abs = itemRepoPath(item, rel);
    if (abs) shell.showItemInFolder(abs);
  });
}

// ---------- proposed commits ----------

/** Drafted messages per work item, with the hash of the changes they were drafted from. */
const drafts = new Map<string, { hash: string; message: string }>();
const drafting = new Map<string, Promise<CommitDraft>>();

function runClaudeOnStdin(input: string): Promise<string | null> {
  const { file, pre } = claudeCommand();
  return new Promise((resolve) => {
    const child = execFile(file, [...pre, '-p'], { windowsHide: true, timeout: 120_000, cwd: os.homedir(), maxBuffer: 4 * 1024 * 1024 }, (err, out) =>
      resolve(err ? null : String(out)),
    );
    child.stdin?.end(input);
  });
}

/** The message for what isn't committed yet: the cached one while the changes are the same. */
function draftCommit(item: string, redraft: boolean): Promise<CommitDraft> {
  const running = drafting.get(item);
  if (running && !redraft) return running;
  const p = (async (): Promise<CommitDraft> => {
    const st = store.item(item);
    if (!st) return { message: null, stale: false, error: 'Unknown work item.' };
    const ch = await pendingChanges(store.folderOf(st));
    if (ch.files.length === 0) return { message: null, stale: false, error: 'Nothing to commit.' };
    const hash = hashText(`${ch.files.join('\n')}\n${ch.diff}`);
    const have = drafts.get(item);
    if (have && have.hash === hash && !redraft) return { message: have.message, stale: false };
    const out = await runClaudeOnStdin(commitPrompt({ key: st.ref.key, title: st.front.title, ...ch }));
    const message = out === null ? null : cleanDraft(out);
    if (!message) return { message: have?.message ?? null, stale: !!have, error: 'Claude could not draft a message; write one yourself.' };
    drafts.set(item, { hash, message });
    return { message, stale: false };
  })().finally(() => drafting.delete(item));
  drafting.set(item, p);
  return p;
}

/** A step ended: if it left code not committed, draft the commit and offer it for review. */
async function proposeCommit(item: string): Promise<void> {
  const st = store.item(item);
  if (!st || !(await isGitRepo(store.folderOf(st)))) return;
  const files = (await pendingChanges(store.folderOf(st))).files.length;
  if (files === 0) return;
  send({ kind: 'commit-proposed', item, files });
  void draftCommit(item, false);
}

// ---------- work items wherever they are (discovery) ----------

/**
 * Where work items can be: the projects root and its folders, every repo the board knows, the
 * worktrees of those repos, and the folders live sessions run in (and their parents).
 */
async function discoverItems(): Promise<void> {
  const root = settings.projectsRoot;
  const folders = new Set<string>([root]);
  for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) if (e.isDirectory() && !e.name.startsWith('.')) folders.add(path.join(root, e.name));
  const repos = new Set(store.registry.items.map((i) => i.repo));
  for (const r of repos) folders.add(r);
  for (const s of store.liveSessions()) {
    let d = s.cwd;
    for (let i = 0; i < 4 && d && path.dirname(d) !== d; i++, d = path.dirname(d)) folders.add(d);
  }
  for (const r of repos) for (const w of await worktrees(r)) folders.add(w);
  await store.discover([...folders]);
}

/** A session in a folder the board hasn't looked at yet: look there once. */
const lookedAt = new Set<string>();
function discoverAround(cwd: string): void {
  const k = cwd.toLowerCase();
  if (!cwd || lookedAt.has(k)) return;
  lookedAt.add(k);
  const folders: string[] = [];
  for (let d = cwd, i = 0; i < 4 && path.dirname(d) !== d; i++, d = path.dirname(d)) folders.push(d);
  void store.discover(folders);
}

/**
 * Parallel work without stepping on each other: the item gets its own worktree next to the repo,
 * on its own branch. `.work` there links to the repo's, so the agent finds its spec, and git in
 * that worktree never sees it.
 */
async function ownWorktree(item: string): Promise<{ ok: boolean; folder?: string; error?: string }> {
  const st = store.item(item);
  if (!st) return { ok: false, error: 'Unknown work item.' };
  if (st.front.worktree) return { ok: true, folder: st.front.worktree };
  const repo = st.ref.repo;
  if (!(await isGitRepo(repo))) return { ok: false, error: 'Not a git repository.' };
  const folder = path.join(path.dirname(repo), `${path.basename(repo)}-${st.ref.key.toLowerCase()}`);
  const branch = st.front.branch && st.front.branch !== st.front.base && st.front.branch !== (await currentBranch(repo)) ? st.front.branch : st.ref.key;
  const r = await addWorktree(repo, folder, branch);
  if (!r.ok) return { ok: false, error: r.error };
  await store.setWorktree(item, folder, branch);
  pushBoard();
  return { ok: true, folder };
}

// ---------- start ----------

const ready = app.whenReady().then(async () => {
  guardNetwork();
  nativeTheme.themeSource = 'dark';
  Menu.setApplicationMenu(null);
  await loadSettings();
  try {
    readState = JSON.parse((await nodeFs.readFile(readStateFile)) ?? '{}');
  } catch {
    readState = {};
  }
  await store.load();
  store.watch();
  await discoverItems();
  await refreshAllUnread();
  store.on((e) => {
    if (e.kind === 'changed') pushBoard();
    else if (e.kind === 'doc') {
      send({ kind: 'doc', item: e.item, rel: e.rel });
      void refreshUnread(e.item);
      if (e.rel.endsWith(`/${RUN_FILE}`)) void autoVerify(e.item);
    }
    else if (e.kind === 'step-ended') {
      send({ kind: 'step-ended', item: e.item, session: e.session, phase: e.phase, name: e.name });
      pushBoard();
      void proposeCommit(e.item);
      void autoVerify(e.item);
    } else if (e.kind === 'needs-input') {
      pushBoard();
      if (settings.notify && Notification.isSupported()) {
        const n = new Notification({ title: APP_NAME, body: `${e.name} needs input`, silent: false });
        n.on('click', () => {
          showWindow();
          const s = store.liveSessions().find((x) => x.id === e.session);
          if (s?.tab && ownTabs().has(s.tab)) send({ kind: 'focus-tab', tab: s.tab });
        });
        n.show();
      }
    }
  });
  await loadLimits();
  // Only this one small file, not the folder's other traffic.
  const stopLimits = nodeFs.watch(dataDir, (name) => name === 'rate-limits.json' && void loadLimits());
  app.on('before-quit', stopLimits);
  createWindow();
  createTray();
  if (!testMode || process.env.COCKPIT_HOTKEY) {
    globalShortcut.register('Control+Alt+K', () => (win?.isVisible() && win.isFocused() ? win.hide() : showWindow()));
  }
  void setupHook();
  if (!process.env.COCKPIT_NO_LIVENESS) {
    setInterval(() => void checkLiveness(), 15_000);
    setTimeout(() => void checkLiveness(), 3000);
  }
});
registerIpc();

app.on('second-instance', showWindow);
app.on('before-quit', () => {
  quitting = true;
  for (const p of ptys.values()) if (p.alive) p.proc.kill();
  for (const c of chats.values()) c.chat.close();
  store.close();
  diffStop?.();
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => {
  // Stay in the tray.
});

