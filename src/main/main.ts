import { exec, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, appendFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, screen, session, shell, Tray } from 'electron';
import { changedLines, docSize, isChangedSinceRead, type ReadState } from '../core/docsPane';
import { branchAhead, commitAll, currentBranch, defaultBase, discardFiles, initRepo, isGitRepo, pendingChanges, repoDiff, repoFiles, addWorktree, worktrees } from '../core/git';
import { featureStrip, featureTitle, parseFeatures, SPECKIT_DIR, SPECKIT_MARKER } from '../core/speckit';
import { cleanDraft, commitPrompt, DRAFT_ARGS, hashText } from '../core/commit';
import { checkCommands, commandsHash, needsApproval, parsePins, type CheckCmd, type CheckPins } from '../core/checkPins';
import { findingKey, maskDiff, scanFiles, secretsView } from '../core/secrets';
import { blockedReason } from '../core/network';
import { quietEnv } from '../core/privacy';
import { addRequirements, diffMentions, findSymbolLine, mentionsViaTests, resolvePath } from '../core/coderefs';
import { buildOverview, orderDocs, section } from '../core/overview';
import { buildBrief, gistOf } from '../core/brief';
import { installHook, uninstallHook } from '../core/hookFile';
import { HOOK_MARK, hookCommand, statusLineCommand } from '../core/hookInstall';
import { installStatusLine } from '../core/hookFile';
import type { RateLimits } from '../core/limits';
import { summarize } from '../core/usage';
import { UsageScanner } from '../core/usageScan';
import { planIntake } from '../core/intake';
import { History } from '../core/history';
import { lineDiff } from '../core/lineDiff';
import { Checkpoints, cleanCheckpoints } from '../core/checkpoints';
import { startLastOpen, updateLastOpen, type LastOpen } from '../core/lastOpen';
import { findInChat, findInDoc, queryWords, Transcripts } from '../core/search';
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
import type { SecretsView } from '../core/secrets';
import type { ChatHit, DocHit } from '../shared/api';
import brandTheme from '../../assets/brand/xterm-theme.json';
import { appName, editorApps, openInEditor } from './editor';
import { claudeCommand, newTabId, pasteAndSubmit, shellCommand, spawnPty, which, type Pty } from './ptys';
import { boot, Live } from './live';
import { Chat, chatAvailable, sdkHistory, sdkQuery } from './chat';
import { ErrorGate, errorText, formatEntry, writeEntry } from '../core/crashLog';
import { exitQuestion, type Running } from '../core/exitQuestion';
import { BAR, clampZoom, DEFAULT_SIZE, nextZoom, parseWindowState, visibleBounds, zoomKey } from '../core/windowState';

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
    const reason = blockedReason(details.url, process.platform === 'win32');
    if (!reason) return cb({});
    void appendFile(blockedLog, `${new Date().toISOString()} ${details.method} ${details.url}${reason === 'not local' ? '' : ` (${reason})`}\n`).catch(() => {});
    cb({ cancel: true });
  });
}

// ---------- uninstall ----------

// `electron . --remove-hook`, before deleting Marrow: its hook and status line leave Claude's settings, nothing else.
const removeHookOnly = process.argv.includes('--remove-hook');
if (removeHookOnly) {
  const file = process.env.COCKPIT_CLAUDE_SETTINGS ?? path.join(os.homedir(), '.claude', 'settings.json');
  // A test run (own data folder) only touches a settings file it was given.
  const mine = existsSync(file) && (!testMode || !!process.env.COCKPIT_CLAUDE_SETTINGS);
  void (mine ? uninstallHook(file) : Promise.resolve()).catch(() => {}).finally(() => process.exit(0));
}

// ---------- single instance, window, tray ----------

if (!removeHookOnly && !app.requestSingleInstanceLock()) {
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
  const shown = !process.argv.includes('--hidden');
  const primary = screen.getPrimaryDisplay();
  const areas = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map((d) => d.workArea);
  const opening = { ...DEFAULT_SIZE, ...visibleBounds(windowState.bounds, areas) };
  win = new BrowserWindow({
    ...opening,
    title: APP_NAME,
    icon: appIcon(),
    backgroundColor: brand.background,
    // CHROME-1 / D4: no native title bar; the top bar is the title bar, Windows' own buttons stay.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: brand.background, symbolColor: brand.foreground, height: Math.round(BAR * windowState.zoom) },
    show: shown,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      zoomFactor: windowState.zoom,
    },
  });
  keepWindowState(win, shown, opening);
  watchRenderer(win);
  const wc = win.webContents;
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      wc.toggleDevTools();
      e.preventDefault();
    }
    const z = input.type === 'keyDown' ? zoomKey(input) : null;
    if (z !== null) {
      e.preventDefault();
      setZoom(nextZoom(windowState.zoom, z));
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

// ---------- window size, place and zoom ----------

const windowFile = path.join(dataDir, 'window.json');
const windowState = parseWindowState(((): string | null => {
  try {
    return readFileSync(windowFile, 'utf8');
  } catch {
    return null;
  }
})());
let windowTimer: NodeJS.Timeout | undefined;
let windowSaved = JSON.stringify(windowState);

function saveWindowState(): void {
  clearTimeout(windowTimer);
  windowTimer = undefined;
  const text = JSON.stringify(windowState);
  if (text === windowSaved) return;
  try {
    writeFileSync(windowFile, text);
    windowSaved = text;
  } catch {
    /* the next start opens as the last one did */
  }
}

function keepWindowState(w: BrowserWindow, shown: boolean, asked: { width: number; height: number }): void {
  // Maximized over its normal place, so restoring it goes back there. maximize() also shows, so a
  // hidden start waits for its first show.
  if (windowState.maximized) {
    if (shown) w.maximize();
    else w.once('show', () => w.maximize());
  }
  // At a scaled display Windows opens it a few pixels larger than asked. Saved as it is, it would
  // grow with every start; so what it added is taken off again.
  const got = w.getNormalBounds();
  const extra = (a: number, b: number) => (a > b && a - b <= 16 ? a - b : 0);
  const grown = { width: extra(got.width, asked.width), height: extra(got.height, asked.height) };
  const note = () => {
    // Minimized or in the tray it has no place of its own.
    if (w.isDestroyed() || w.isMinimized() || !w.isVisible()) return;
    const b = w.getNormalBounds();
    windowState.bounds = { ...b, width: b.width - grown.width, height: b.height - grown.height };
    windowState.maximized = w.isMaximized();
    windowTimer ??= setTimeout(saveWindowState, 500);
  };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize', 'close'] as const) w.on(ev as 'resize', note);
  // Windows is shutting down: no question, no tray.
  w.on('session-end', () => {
    quitting = true;
    saveWindowState();
  });
  w.webContents.on('did-finish-load', () => w.webContents.setZoomFactor(windowState.zoom));
}

function setZoom(factor: number): void {
  if (!win || win.isDestroyed()) return;
  windowState.zoom = clampZoom(factor);
  win.webContents.setZoomFactor(windowState.zoom);
  // The Windows buttons stay as tall as the top bar.
  win.setTitleBarOverlay({ color: brand.background, symbolColor: brand.foreground, height: Math.round(BAR * windowState.zoom) });
  windowTimer ??= setTimeout(saveWindowState, 500);
  send({ kind: 'zoom', factor: windowState.zoom });
}

// ---------- errors: a log on this PC, and a note in the window ----------

const errorLog = path.join(dataDir, 'errors.log');
const errorGate = new ErrorGate();
/** A note for a window that isn't there (yet). */
let errorNote: { text: string; note?: boolean } | null = null;
let rendererReady = false;

function report(where: string, e: unknown, toast = true): void {
  const t = errorText(e);
  const g = errorGate.take(where, t, Date.now());
  if (!g.log) return;
  writeEntry(errorLog, formatEntry(new Date().toISOString(), where, t, g.repeated));
  console.error(`${where}:`, t.stack || t.message);
  if (!toast || !g.toast || quitting) return;
  const line = t.message.split('\n')[0];
  const text = line.length > 180 ? `${line.slice(0, 179)}…` : line;
  if (rendererReady) send({ kind: 'error', text });
  else errorNote ??= { text };
}

process.on('uncaughtException', (e) => report('main', e));
process.on('unhandledRejection', (e) => report('main', e));
app.on('child-process-gone', (_e, d) => {
  if (quitting || d.reason === 'clean-exit' || d.reason === 'killed') return;
  report('process', `The ${d.type} process ended (${d.reason}, code ${d.exitCode}).`);
});

let lastReload = 0;

/** The window's page can crash; the sessions live here, so it loads again and shows them. */
function watchRenderer(w: BrowserWindow): void {
  const wc = w.webContents;
  wc.on('did-start-loading', () => (rendererReady = false));
  // SAFE-1: a new window that throws before it is up is not waited for.
  wc.on('console-message', (e) => e.level === 'error' && /^Uncaught\b/.test(e.message) && swapTry?.(false));
  wc.on('did-finish-load', () => {
    rendererReady = true;
    if (errorNote) send({ kind: 'error', ...errorNote });
    errorNote = null;
  });
  wc.on('render-process-gone', (_e, d) => {
    rendererReady = false;
    if (quitting || d.reason === 'clean-exit') return;
    if (swapTry) return swapTry(false);
    report('window', `The window's page ended (${d.reason}, code ${d.exitCode}).`, false);
    if (Date.now() - lastReload > 60_000) {
      lastReload = Date.now();
      errorNote = { text: 'The window crashed and was loaded again. Your sessions kept running.', note: true };
      setImmediate(() => !w.isDestroyed() && wc.reload());
      return;
    }
    // Again so soon: not in a loop, I decide.
    void dialog
      .showMessageBox({ type: 'warning', title: APP_NAME, message: `${APP_NAME}'s window crashed again.`, detail: 'Your sessions keep running.', buttons: ['Load again', 'Show log', 'Close'], cancelId: 2, noLink: true })
      .then(({ response }) => {
        if (response === 1) shell.showItemInFolder(errorLog);
        if (response !== 2 && !w.isDestroyed()) wc.reload();
      });
  });
  wc.on('preload-error', (_e, _p, err) => report('preload', err));
  w.on('unresponsive', () => report('window', 'The window does not respond.', false));
}

// ---------- this marrow (COCKPIT-12) ----------

const UP_WAIT_MS = 10_000;
/** A new window that is loading: told whether it came up. */
let swapTry: ((ok: boolean) => void) | null = null;
/** The page is asked to say when it can go; asked again if it had to load in between. */
let swapAsked: (() => void) | null = null;

const comesUp = (w: BrowserWindow, dir: string) =>
  new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => swapTry?.(false), UP_WAIT_MS);
    swapTry = (ok) => {
      clearTimeout(timer);
      swapTry = null;
      resolve(ok);
    };
    // A file that isn't there rejects; so does a page that navigates again, which none does here.
    w.loadFile(path.join(dir, 'index.html')).catch(() => swapTry?.(false));
  });

/** LIVE-2: only the page changes. Terminals and chats live in this process and don't notice. */
async function swapWindow(dir: string, backTo: string): Promise<boolean> {
  if (!win || win.isDestroyed()) return false;
  await new Promise<void>((resolve) => {
    swapAsked = resolve;
    send({ kind: 'swap' });
  });
  if (!win || win.isDestroyed()) return false;
  if (await comesUp(win, dir)) return true;
  if (win && !win.isDestroyed()) await comesUp(win, backTo);
  return false;
}

const live = boot
  ? new Live(boot, {
      changed: (view) => send({ kind: 'marrow', view }),
      swap: swapWindow,
    })
  : null;
let liveStarted = false;

function registerMarrow(): void {
  ipcMain.on('windowUp', () => {
    swapTry?.(true);
    if (swapAsked) send({ kind: 'swap' });
    if (liveStarted) return;
    liveStarted = true;
    void live?.started().catch((e) => report('marrow', e));
  });
  ipcMain.on('swapReady', () => {
    swapAsked?.();
    swapAsked = null;
  });
  handle('marrow', () => live?.view() ?? null);
  handle('marrowChanges', () => live?.changes() ?? []);
  handle('marrowDiff', (hash: string) => live?.diff(String(hash)) ?? '');
  handle('marrowUndo', (hash: string) => live?.undo(String(hash)) ?? { ok: false });
  handle('marrowRestart', (sure: boolean) => {
    const list = running();
    const question = exitQuestion(list);
    if (question && !sure) {
      const shells = list.filter((r) => r.kind === 'shell').map((r) => r.name);
      return shells.length ? `${question} These shells end for good: ${shells.join(', ')}.` : question;
    }
    if (!live?.takeNext()) return null;
    // A test starts it again itself.
    if (!testMode) app.relaunch();
    quitNow();
    return null;
  });
  handle('openSource', async () => void (live && (await shell.openPath(live.source))));
}

// ---------- Exit ----------

const EXIT_WAIT_MS = 3000;
/** The question that is out; `shown` once the window says it is on screen. */
let askedExit: { shown: boolean } | null = null;

function running(): Running[] {
  const cards = store.view(ownTabs()).cards;
  const of = (kind: Running['kind'], tab: string, title: string, busy = false): Running => {
    const s = cards.find((c) => c.session.tab === tab)?.session;
    const status = s?.status === 'needs-input' || s?.status === 'working' ? s.status : busy ? 'working' : 'ready';
    return { kind, name: s?.name ?? title, status };
  };
  return [
    ...[...chats.values()].filter((c) => c.chat.alive).map((c) => of('claude', c.chat.tab, c.title, c.chat.busy)),
    ...[...ptys.values()].filter((p) => p.alive).map((p) => of(p.kind, p.tab, p.title)),
  ];
}

function quitNow(): void {
  quitting = true;
  app.quit();
}

/** Exit in the tray menu: asks when it would end something. Any other way to quit doesn't ask. */
async function exitApp(): Promise<void> {
  const text = exitQuestion(running());
  if (!text || !win || win.isDestroyed()) return quitNow();
  showWindow();
  const asked = (askedExit = { shown: false });
  send({ kind: 'confirm-exit', text });
  await new Promise((r) => setTimeout(r, EXIT_WAIT_MS));
  // The page shows it (or was already answered): it waits for me, however long.
  if (askedExit !== asked || asked.shown || quitting) return;
  askedExit = null;
  // A page that hangs or is gone can't ask, so Windows does: Exit always works.
  const { response } = await dialog.showMessageBox({ type: 'question', title: APP_NAME, message: `Exit ${APP_NAME}?`, detail: text, buttons: ['End all and exit', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true });
  if (response === 0) quitNow();
}
// Test runs trigger the tray's Exit.
if (testMode) (globalThis as { __cockpitExit?: () => Promise<void> }).__cockpitExit = exitApp;

function createTray(): void {
  tray = new Tray(appIcon());
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open ${APP_NAME}`, click: showWindow },
      { type: 'separator' },
      {
        label: 'Exit',
        click: () => void exitApp(),
      },
    ]),
  );
  tray.on('click', showWindow);
}

/** The end of what each terminal printed, for a window that has to load again. */
const backlog = new Map<string, string>();
const BACKLOG = 200_000;

function send(e: MainEvent): void {
  if (e.kind === 'pty-data') {
    const all = (backlog.get(e.tab) ?? '') + e.data;
    // Cut well past the limit, so not every byte copies it all.
    backlog.set(e.tab, all.length > 2 * BACKLOG ? all.slice(-BACKLOG) : all);
  } else if (e.kind === 'pty-exit') backlog.delete(e.tab);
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
  return { tab: c.chat.tab, kind: 'claude', title: c.title, cwd: c.chat.cwd, item: c.item, ui: 'chat', session: c.chat.sessionId };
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
      historyFn: sdkHistory(),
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
  void chat.start(prompt, startMode()).catch((e) => send({ kind: 'toast', text: `Could not start claude: ${(e as Error).message}` }));
  const info = chatInfo(entry);
  send({ kind: 'tab-opened', info, focus });
  pushBoard();
  return info;
}

// ---------- sessions open last time (LAST-1) ----------

const lastOpenFile = path.join(dataDir, 'open-sessions.json');
let lastOpen: LastOpen | null = null;
let lastOpenWrite: Promise<void> = Promise.resolve();
function saveLastOpen(next: LastOpen): void {
  if (JSON.stringify(next) === JSON.stringify(lastOpen)) return;
  const offered = lastOpen?.last.length;
  lastOpen = next;
  lastOpenWrite = lastOpenWrite.then(() => nodeFs.writeFile(lastOpenFile, JSON.stringify(next, null, 2))).catch(() => {});
  if (offered !== next.last.length) send({ kind: 'last-sessions', list: next.last });
}
/** Closing Marrow ends its sessions: what was open is what it was before that. */
function keepOpen(): void {
  if (quitting || !lastOpen) return;
  const own = ownTabs();
  // Without a prompt there is no conversation to go back to.
  const open = store.liveSessions().filter((s) => s.tab && own.has(s.tab) && s.firstPrompt);
  saveLastOpen(updateLastOpen(lastOpen, open.map((s) => ({ id: s.id, name: s.firstPrompt!, cwd: s.cwd, item: store.itemOfSession(s), at: s.updatedAt }))));
}

let boardTimer: NodeJS.Timeout | undefined;
function pushBoard(): void {
  if (boardTimer) return;
  boardTimer = setTimeout(() => {
    boardTimer = undefined;
    // A session started anywhere may run next to work items the board doesn't know yet.
    for (const x of store.liveSessions()) discoverAround(x.cwd);
    const board = store.view(ownTabs());
    keepOpen();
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

/** AUTO-1: auto unless I chose otherwise. Claude falls back to asking where auto isn't available. */
const startMode = (): PermissionMode => settings.startMode ?? 'auto';

function openClaude(o: OpenClaude, focus = true): TabInfo {
  if (wantsChat(o)) return openChat(o, focus);
  const { file, pre } = claudeCommand();
  // The CLI calls asking "manual".
  const args = [...pre, '--permission-mode', startMode() === 'default' ? 'manual' : startMode(), ...(o.args ?? [])];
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

// ---------- artifact history (HIST-1) ----------

const history = new History(nodeFs, path.join(dataDir, 'history'));
/** An artifact in the item's own .work folder: the only files a restore writes (spec-kit's are read-only here). */
function isOwnDoc(item: string, rel: unknown): rel is string {
  const st = store.item(item);
  return !!st && typeof rel === 'string' && rel.toLowerCase().startsWith(`.work/${st.ref.key}/`.toLowerCase()) && /^\.work\/[^/\\]+\/[^/\\]+\.md$/i.test(rel) && !/\/task\.md$/i.test(rel);
}
async function keepVersion(item: string, rel: string): Promise<void> {
  const abs = /\/task\.md$/i.test(rel) ? null : itemRepoPath(item, rel);
  const text = abs ? await nodeFs.readFile(abs) : null;
  // History is a safety net: it must never get in the way of what it protects.
  if (text !== null) await history.record(item, rel, text).catch(() => {});
}
/** What is there when Marrow starts; changes after that come one by one. */
async function keepAll(): Promise<void> {
  for (const id of [...store.items.keys()]) for (const d of await itemDocs(id)) await keepVersion(id, d.rel);
}
/** Artifacts that were there once and are gone now. */
async function lostDocs(item: string): Promise<string[]> {
  const out: string[] = [];
  for (const rel of await history.docs(item)) if (isOwnDoc(item, rel) && !existsSync(itemRepoPath(item, rel) ?? '')) out.push(rel);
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
  const snapshot = snapshotText(r.wf, st.ref.key);
  // Pinned before the agent can touch the file; as read back, so "unchanged" is exact (SAFE-1).
  const own = parseSnapshot(snapshot);
  // Only for a workflow of mine: one that lives in the repo came with it, or an agent wrote it, and
  // starting it shows me no commands. Its checks wait for my first look.
  if (path.relative(myWorkflows, path.dirname(path.resolve(file))) === '') await pinChecks(item, checkCommands(own.ok ? own.wf : r.wf));
  await writeFile(itemFile(st, SNAPSHOT_FILE), snapshot);
  // The workflow says what has to happen: a spec step is in it, or not needed.
  if (st.front.phase === 'spec') await store.moveTo(item, 'work', `workflow ${r.wf.name}`);
  await store.log(item, 'workflow · started', `${r.wf.name} · ${autonomy(r.wf).label}`);
  return openClaude({ cwd: store.folderOf(st), prompt: runPrompt(r.wf, st.ref.key), item, phase: 'work' });
}

const verifying = new Set<string>();

/** SAFE-1: the check commands I agreed to, per item. Here and not in the repo, where the agent writes. */
const pinsFile = path.join(dataDir, 'check-pins.json');
let pinsLoad: Promise<CheckPins> | null = null;
const checkPins = () => (pinsLoad ??= nodeFs.readFile(pinsFile).then(parsePins));
async function pinChecks(item: string, cmds: CheckCmd[]): Promise<void> {
  const pins = await checkPins();
  pins[item] = cmds;
  await nodeFs.writeFile(pinsFile, JSON.stringify(pins, null, 2));
}

function runCheck(cmd: string, cwd: string): Promise<Omit<Verified, 'id'>> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    exec(cmd, { cwd, windowsHide: true, timeout: 15 * 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, out, errOut) => {
      const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
      resolve({ ok: !err, code, tail: tail(`${out ?? ''}${errOut ? `\n${errOut}` : ''}`), ms: Date.now() - t0 });
    });
  });
}

/**
 * Cockpit's own proof: every check with a command runs again where the item's code is. Only commands
 * I agreed to: the ones pinned when I started the workflow, or `approved`, the hash of what I just
 * read and said yes to. The file is read once; what is compared is what runs.
 */
async function verifyWorkflow(item: string, approved?: string): Promise<void> {
  const st = store.item(item);
  if (!st || verifying.has(item)) return;
  verifying.add(item);
  const rel = `.work/${st.ref.key}/${RUN_FILE}`;
  try {
    const snap = parseSnapshot((await nodeFs.readFile(itemFile(st, SNAPSHOT_FILE))) ?? '');
    if (!snap.ok) return;
    const checks = checkCommands(snap.wf);
    if (needsApproval((await checkPins())[item], checks)) {
      if (approved !== commandsHash(checks)) {
        if (approved) send({ kind: 'toast', text: 'The checks changed again. Nothing ran.' });
        return;
      }
      await pinChecks(item, checks);
      // Results of other commands say nothing about these.
      await rm(itemFile(st, VERIFIED_FILE), { force: true });
      await store.log(item, 'workflow · checks approved', checks.map((c) => c.id).join(', '));
    }
    if (!checks.length) return;
    send({ kind: 'doc', item, rel });
    const results: Verified[] = [];
    for (const c of checks) results.push({ id: c.id, ...(await runCheck(c.run, store.folderOf(st))) });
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
  const approval = needsApproval((await checkPins())[item], checkCommands(snap.wf));
  const runAbs = itemFile(st, RUN_FILE);
  const runStat = await stat(runAbs).catch(() => null);
  const evidence = (await readdir(itemFile(st, 'evidence')).catch(() => [] as string[])).map((n) => `.work/${st.ref.key}/evidence/${n}`);
  const status = workflowStatus({
    wf: snap.wf,
    run: parseRun(await nodeFs.readFile(runAbs)),
    // A result that came with the repo, or belongs to other commands, is not Cockpit's word.
    verified: approval ? null : parseVerified(await nodeFs.readFile(itemFile(st, VERIFIED_FILE))),
    runChangedAt: runStat ? new Date(runStat.mtimeMs).toISOString() : null,
    evidence,
    working,
  });
  return { ...status, rel: `.work/${st.ref.key}/${SNAPSHOT_FILE}`, verifying: verifying.has(item), approval, folder: store.folderOf(st) };
}

/** Once the agent is through, the checks run again by themselves: automated means I don't press anything. */
async function autoVerify(item: string): Promise<void> {
  const card = store.view(ownTabs()).items.find((c) => c.id === item);
  const working = card?.sessions.some((x) => x.status === 'working') ?? false;
  const v = await workflowView(item, working);
  if (v?.approval) {
    // Automated means I'm not looking: say once that it waits for me.
    if (v.complete && !working && askedFor.get(item) !== v.approval.hash) {
      askedFor.set(item, v.approval.hash);
      if (settings.notify && Notification.isSupported()) new Notification({ title: APP_NAME, body: `${store.item(item)?.ref.key}: the checks wait for your approval` }).show();
    }
    return;
  }
  if (v?.needsVerify && !v.verifying) await verifyWorkflow(item);
}
const askedFor = new Map<string, string>();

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
  const working = live.some((s) => s.status === 'working');
  const h = workflowHeadline(w, working, w.approval?.why ?? null);
  const action: Headline['action'] = w.approval && w.complete && !working && !w.waitingAt ? 'review-checks' : h.tone === 'done' ? null : live.length ? 'go-to-session' : h.tone === 'busy' ? null : 'start-session';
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
    lost: await lostDocs(item),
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

// ---------- search inside (FIND-1) ----------

const transcripts = new Transcripts(claudeProjects);
let chatSearch = 0;
async function searchDocs(q: string): Promise<DocHit[]> {
  const words = queryWords(q);
  const out: DocHit[] = [];
  for (const [id, st] of store.items) for (const d of await itemDocs(id)) for (const hit of findInDoc(d.md, words)) out.push({ item: id, key: st.front.key, rel: d.rel, ...hit });
  return out.slice(0, 30);
}
/** Sessions Marrow knows, newest first. A newer search stops this one: nobody reads its result. */
async function searchChats(q: string): Promise<ChatHit[] | null> {
  const n = ++chatSearch;
  const words = queryWords(q);
  const live = store.liveSessions();
  const seen = new Set(live.map((s) => s.id));
  const all = [...live, ...(await store.closedSessions()).filter((s) => !seen.has(s.id))].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 300);
  await transcripts.locate();
  const out: ChatHit[] = [];
  for (const s of all) {
    if (n !== chatSearch) return null;
    const hits = findInChat(await transcripts.said(s.id, () => n === chatSearch), words);
    const item = store.itemOfSession(s);
    if (hits.length) out.push({ id: s.id, name: s.firstPrompt ?? s.id.slice(0, 8), key: item ? (store.item(item)?.front.key ?? null) : null, cwd: s.cwd, at: s.updatedAt, live: seen.has(s.id), hits });
    if (out.length >= 20) break;
    await new Promise((r) => setImmediate(r));
  }
  return n === chatSearch ? out : null;
}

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
    try {
      await ready;
      return await fn(...args);
    } catch (e) {
      report(`call ${name}`, e);
      throw e;
    }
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
  handle('chatUndoPreview', async (tab: string, id: string) => {
    const chat = chats.get(tab)?.chat;
    const p = chat ? await chat.undoPreview(String(id)) : null;
    if (!chat || !p) return null;
    const here = chat.cwd.toLowerCase();
    const others = store.liveSessions().filter((s) => s.id !== chat.sessionId && s.status === 'working' && s.cwd.toLowerCase() === here).map((s) => s.firstPrompt ?? s.id.slice(0, 8));
    return { ...p, others };
  });
  handle('chatUndo', async (tab: string, id: string, now: string) => {
    const c = chats.get(tab);
    if (!c) return { ok: false, error: 'The session is closed.' };
    const r = await c.chat.undo(String(id), String(now));
    if (r.ok && c.item) {
      await store.log(c.item, 'undo · files put back');
      send({ kind: 'diff-changed', item: c.item });
    }
    return r;
  });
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
  handle('searchDocs', (q: string) => searchDocs(String(q ?? '').slice(0, 200)));
  handle('searchChats', (q: string) => searchChats(String(q ?? '').slice(0, 200)));
  handle('lastSessions', () => lastOpen?.last ?? []);
  handle('forgetLast', (ids: string[]) => lastOpen && saveLastOpen({ ...lastOpen, last: lastOpen.last.filter((s) => !ids.includes(s.id)) }));
  handle('resume', async (id: string, focus?: boolean) => {
    const s = await store.findSession(id);
    if (!s) return null;
    const { args, cwd } = resumeCommand(s);
    const item = store.itemOfSession(s);
    return openClaude({ cwd, args, item, phase: s.phase, title: `↻ ${s.firstPrompt ?? id.slice(0, 8)}` }, focus !== false);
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
  handle('verifyWorkflow', (item: string, approved?: string) => verifyWorkflow(item, typeof approved === 'string' ? approved : undefined));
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
  handle('docHistory', async (item: string, rel: string) => ({ versions: await history.versions(item, String(rel)), canRestore: isOwnDoc(item, rel) }));
  handle('docVersion', async (item: string, rel: string, id: string) => {
    const text = await history.read(item, String(rel), String(id));
    const abs = itemRepoPath(item, rel);
    if (text === null || !abs) return null;
    const now = await nodeFs.readFile(abs);
    return { rows: lineDiff(text, now ?? ''), html: renderDoc(text).html, gone: now === null, same: now === text };
  });
  handle('restoreDoc', async (item: string, rel: string, id: string) => {
    const abs = isOwnDoc(item, rel) ? itemRepoPath(item, rel) : null;
    const text = abs ? await history.read(item, rel, String(id)) : null;
    if (!abs || text === null) return false;
    // What is there now is kept first, so a restore can itself be taken back.
    await keepVersion(item, rel);
    await writeChecks(item, abs, text);
    await keepVersion(item, rel);
    await store.log(item, 'history · restored', `${path.basename(abs)} as of ${id.slice(0, 13)}`);
    return true;
  });
  handle('readDoc', async (item: string, rel: string): Promise<OpenedDoc | null> => {
    const abs = itemRepoPath(item, rel);
    if (!abs || !/\.md$/i.test(abs)) return null;
    const src = await nodeFs.readFile(abs);
    if (src === null) return null;
    void keepVersion(item, rel);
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
  handle('commitDraft', (item: string, redraft?: boolean, approved?: string, excluded?: string[]) => draftCommit(item, redraft === true, approved, leftOut(excluded)));
  handle('commit', async (item: string, message: string, approved?: string, excluded?: string[]) => {
    const st = store.item(item);
    if (!st) return { ok: false, error: 'Unknown work item.' };
    // SEC-1: the confirmation counts for these findings only; what got staged may hold no others.
    let seen = new Set<string>();
    let secrets: SecretsView | null = null;
    const r = await commitAll(store.folderOf(st), String(message ?? ''), (scan, staged) => {
      const raw = scanFiles(scan);
      if (staged) return raw.every((f) => seen.has(findingKey(f, secretsKey))) ? null : 'A file changed while committing and may hold a secret. Nothing was committed.';
      seen = new Set(raw.map((f) => findingKey(f, secretsKey)));
      secrets = secretsView(scan, secretsKey);
      return !secrets || secrets.token === approved ? null : 'Possible secrets: confirm them first.';
    }, leftOut(excluded));
    if (!r.ok) return { ...r, secrets };
    if (r.ok) {
      drafts.delete(item);
      await store.log(item, `${st.front.phase} · commit`, `${r.hash} ${String(message).split('\n')[0]}`);
      send({ kind: 'diff-changed', item });
      pushBoard();
    }
    return r;
  });
  handle('discard', (item: string, paths: string[]) => discard(item, leftOut(paths)));
  handle('undiscard', (item: string, id: string) => undiscard(item, String(id)));
  handle('diff', async (item: string, want?: DiffScope, excluded?: string[]): Promise<DiffView> => {
    const st = store.item(item);
    if (!st) return { files: [], note: 'Unknown work item.', base: '', ahead: 0, mentions: {}, scope: 'branch', pending: 0, chosen: 0, discarded: [], secrets: null };
    const base = st.front.base || 'main';
    const all = await pendingChanges(store.folderOf(st));
    const pending = all.files.length;
    const out = leftOut(excluded);
    const next = out.length ? await pendingChanges(store.folderOf(st), out) : all;
    // Something to commit: show what the commit would take, unless I asked for the whole branch.
    const scope: DiffScope = want ?? (pending > 0 ? 'next' : 'branch');
    const d = await repoDiff(store.folderOf(st), scope === 'next' ? 'HEAD' : base);
    // The work item's own docs are what the diff is read against, not part of it.
    const files = d.files.filter((f) => !/^\.work\//.test(f.path));
    const [docs, repoAll] = await Promise.all([itemDocs(item), filesOf(store.folderOf(st))]);
    const every = [...new Set([...repoAll, ...files.map((f) => f.path)])];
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
    // The ref the branch really left (origin/<base> when the local base is stale), so the title says it.
    const against = scope === 'branch' && d.from ? d.from : base;
    return { files, note: d.note, base: against, ahead, mentions, scope, pending, chosen: next.files.length, discarded: await discardedOf(item), secrets: secretsView(next.scan, secretsKey) };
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
  handle('openInEditor', async (item: string, rel: string, line: number | null, using?: string) => {
    const abs = itemRepoPath(item, rel);
    if (!abs) return;
    await openInEditor(typeof using === 'string' && using ? using : (settings.editor ?? ''), abs, typeof line === 'number' && line > 0 ? line : null, (f) => void shell.openPath(f));
  });
  handle('editorName', () => (settings.editor ? appName(settings.editor) : null));
  handle('editorApps', () => editorApps(settings.editor ?? ''));
  handle('pickEditor', async () => {
    const r = await dialog.showOpenDialog({ title: 'Open code files with', properties: ['openFile'], filters: [{ name: 'Programs', extensions: ['exe', 'cmd', 'bat'] }] });
    const cmd = r.canceled ? null : r.filePaths[0];
    return cmd ? { cmd, name: appName(cmd) } : null;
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
  ipcMain.on('exitAsked', () => askedExit && (askedExit.shown = true));
  ipcMain.on('exitAnswer', (_e, ok: boolean) => {
    askedExit = null;
    if (ok === true) quitNow();
  });
  ipcMain.on('zoom', (_e, dir: number) => setZoom(nextZoom(windowState.zoom, Number(dir) || 0)));
  ipcMain.on('reportError', (_e, where: string, message: string, stack: string) => report(String(where), { message: String(message), stack: String(stack ?? '') }));
  handle('showErrorLog', () => {
    if (!existsSync(errorLog)) writeEntry(errorLog, `${new Date().toISOString()} no errors yet\n`);
    shell.showItemInFolder(errorLog);
  });
  handle('ptyBacklog', (tab: string) => (backlog.get(tab) ?? '').slice(-BACKLOG));
  handle('showFile', (item: string, rel: string) => {
    const abs = itemRepoPath(item, rel);
    if (abs) shell.showItemInFolder(abs);
  });
}

// ---------- proposed commits ----------

/** Drafted messages per work item, with the hash of the changes they were drafted from. */
const drafts = new Map<string, { hash: string; message: string }>();
const drafting = new Map<string, Promise<CommitDraft>>();
/** Approvals of found secrets hold for this run only, and stand for values without holding them. */
const secretsKey = randomBytes(32);

function runClaudeOnStdin(input: string): Promise<string | null> {
  const { file, pre } = claudeCommand();
  return new Promise((resolve) => {
    const child = execFile(file, [...pre, ...DRAFT_ARGS], { env: quietEnv(process.env), windowsHide: true, timeout: 120_000, cwd: os.homedir(), maxBuffer: 4 * 1024 * 1024 }, (err, out) =>
      resolve(err ? null : String(out)),
    );
    child.stdin?.end(input);
  });
}

/**
 * The message for what isn't committed yet: the cached one while the changes are the same. With a
 * possible secret in them nothing goes to Claude unless I approved exactly those findings.
 */
function draftCommit(item: string, redraft: boolean, approved?: string, excluded: string[] = []): Promise<CommitDraft> {
  const running = drafting.get(item);
  if (running && !redraft && !approved) return running;
  const p = (async (): Promise<CommitDraft> => {
    const st = store.item(item);
    if (!st) return { message: null, stale: false, error: 'Unknown work item.' };
    const ch = await pendingChanges(store.folderOf(st), excluded);
    if (ch.files.length === 0) return { message: null, stale: false, error: 'Nothing to commit.' };
    const hash = hashText(`${ch.files.join('\n')}\n${ch.diff}`);
    const have = drafts.get(item);
    if (have && have.hash === hash && !redraft) return { message: have.message, stale: false };
    const secrets = secretsView(ch.scan, secretsKey);
    if (secrets && secrets.token !== approved) return { message: have?.message ?? null, stale: !!have, secrets };
    const out = await runClaudeOnStdin(commitPrompt({ key: st.ref.key, title: st.front.title, files: ch.files, stat: ch.stat, diff: maskDiff(ch.diff) }));
    const message = out === null ? null : cleanDraft(out);
    if (!message) return { message: have?.message ?? null, stale: !!have, error: 'Claude could not draft a message; write one yourself.' };
    drafts.set(item, { hash, message });
    return { message, stale: false };
  })().finally(() => drafting.delete(item));
  drafting.set(item, p);
  return p;
}

// ---------- discarded changes (GIT-1) ----------

const leftOut = (x: unknown): string[] => (Array.isArray(x) ? x.filter((p): p is string => typeof p === 'string' && p !== '') : []);

/** What I threw away, so it can come back for a week: where the copy is, and what was left after. */
interface Discarded {
  id: string;
  at: string;
  paths: string[];
  then: string;
  now: string;
}
const discardsFile = path.join(dataDir, 'discards.json');
async function readDiscards(): Promise<Record<string, Discarded[]>> {
  try {
    return JSON.parse((await nodeFs.readFile(discardsFile)) ?? '{}') as Record<string, Discarded[]>;
  } catch {
    return {};
  }
}
async function changeDiscards(item: string, fn: (list: Discarded[]) => Discarded[]): Promise<void> {
  const all = await readDiscards();
  const week = Date.now() - 7 * 86_400_000;
  all[item] = fn(all[item] ?? []).filter((d) => Date.parse(d.at) > week).slice(-20);
  await nodeFs.writeFile(discardsFile, JSON.stringify(all, null, 2));
}
const discardedOf = async (item: string) => ((await readDiscards())[item] ?? []).map(({ id, at, paths }) => ({ id, at, paths })).reverse();
/** One store per folder: the same for its whole life, so a discard can come back after a restart. */
const discardStore = (folder: string) => Checkpoints.open(folder, path.join(dataDir, 'checkpoints', `discard-${hashText(folder.toLowerCase())}`));

async function discard(item: string, paths: string[]): Promise<{ ok: boolean; error?: string; id?: string }> {
  const st = store.item(item);
  if (!st) return { ok: false, error: 'Unknown work item.' };
  const folder = store.folderOf(st);
  const c = await discardStore(folder).catch(() => null);
  const then = c ? await c.take(30_000) : null;
  // No copy, no discard: this is the only place the change exists.
  if (!c || !then) return { ok: false, error: 'Could not keep a copy, so nothing was discarded.' };
  const r = await discardFiles(folder, paths);
  const now = await c.take(30_000);
  const id = `d${Date.now().toString(36)}`;
  if (now && r.paths.length) await changeDiscards(item, (l) => [...l, { id, at: new Date().toISOString(), paths: r.paths, then, now }]);
  if (r.ok) await store.log(item, 'changes · discarded', r.paths.join(', '));
  send({ kind: 'diff-changed', item });
  return { ok: r.ok, error: r.error, id };
}

async function undiscard(item: string, id: string): Promise<{ ok: boolean; error?: string }> {
  const st = store.item(item);
  const d = (await readDiscards())[item]?.find((x) => x.id === id);
  const c = st ? await discardStore(store.folderOf(st)).catch(() => null) : null;
  if (!st || !d || !c) return { ok: false, error: 'That copy is gone.' };
  const r = await c.restore(d.then, d.now, d.paths);
  if (!r.ok) return r;
  await changeDiscards(item, (l) => l.filter((x) => x.id !== id));
  await store.log(item, 'changes · brought back', d.paths.join(', '));
  send({ kind: 'diff-changed', item });
  return r;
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
  if (removeHookOnly) return;
  guardNetwork();
  nativeTheme.themeSource = 'dark';
  Menu.setApplicationMenu(null);
  await loadSettings();
  try {
    readState = JSON.parse((await nodeFs.readFile(readStateFile)) ?? '{}');
  } catch {
    readState = {};
  }
  lastOpen = startLastOpen(await nodeFs.readFile(lastOpenFile), Date.now());
  await store.load();
  store.watch();
  await discoverItems();
  await refreshAllUnread();
  store.on((e) => {
    if (e.kind === 'changed') pushBoard();
    else if (e.kind === 'doc') {
      void keepVersion(e.item, e.rel);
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
  // After the window: the board comes first.
  setTimeout(() => void keepAll().catch(() => {}), 1500);
  void cleanCheckpoints(path.join(dataDir, 'checkpoints'));
  if (!testMode || process.env.COCKPIT_HOTKEY) {
    globalShortcut.register('Control+Alt+K', () => (win?.isVisible() && win.isFocused() ? win.hide() : showWindow()));
  }
  void setupHook();
  if (!process.env.COCKPIT_NO_LIVENESS) {
    setInterval(() => void checkLiveness(), 15_000);
    setTimeout(() => void checkLiveness(), 3000);
  }
});
// Nothing on screen would say so: a start that failed must not stay behind without a window.
void ready.catch((e) => {
  if (win) return;
  report('start', e);
  if (!testMode) dialog.showErrorBox(APP_NAME, `${APP_NAME} could not start: ${(e as Error)?.message ?? e}\n\nDetails: ${errorLog}`);
  app.exit(1);
});
registerIpc();
registerMarrow();

app.on('second-instance', showWindow);
app.on('before-quit', () => {
  quitting = true;
  saveWindowState();
  live?.close();
  if (app.isReady()) session.defaultSession.flushStorageData();
  for (const p of ptys.values()) if (p.alive) p.proc.kill();
  for (const c of chats.values()) c.chat.close();
  store.close();
  diffStop?.();
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => {
  // Stay in the tray.
});

