import type { Lane } from '../core/board';
import type { FileChange } from '../core/checkpoints';
import type { LastSession } from '../core/lastOpen';
import type { Snippet } from '../core/search';
import type { Version } from '../core/history';
import type { DiffRow } from '../core/lineDiff';
import type { DiffFile } from '../core/diff';
import type { DocSize } from '../core/docsPane';
import type { Detail } from '../core/items';
import type { AlwaysRule } from '../core/permissionText';
import type { Heading } from '../core/render';
import type { ArchiveView, BoardView } from '../core/store';
import type { TaskFront } from '../core/task';
import type { WhyAnswer } from '../core/why';
import type { Mention } from '../core/coderefs';
import type { Overview } from '../core/overview';
import type { Check, Headline, StripStep } from '../core/steps';
import type { NextStep } from '../core/flow';
import type { RateLimits } from '../core/limits';
import type { UsageSummary } from '../core/usage';
import type { Workflow, WorkflowStatus } from '../core/workflows';
import type { CheckApproval } from '../core/checkPins';
import type { SecretsView } from '../core/secrets';

export interface TabInfo {
  tab: string;
  kind: 'claude' | 'shell';
  title: string;
  cwd: string;
  item: string | null;
  /** CHAT-1: a Claude session shown as a chat (Agent SDK) rather than a terminal. */
  ui?: 'chat' | 'terminal';
  /** A chat's Claude session, once it has an id. */
  session?: string | null;
}

/** CHAT-1: a block of an assistant message as the chat shows it. */
export type ChatBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool'; id: string; name: string; input: Record<string, unknown> };

export type PermissionMode = 'auto' | 'default' | 'acceptEdits' | 'plan';

/** CHAT-1: what happens in a chat session, in order. Main keeps the log, so a reload can replay it. */
export type ChatEvent =
  | { t: 'init'; sessionId: string; commands: string[]; model: string; cwd: string }
  | { t: 'user'; id: string; text: string }
  /** Streaming text of the assistant message `id`; the full block follows as 'assistant'. */
  | { t: 'delta'; id: string; text: string }
  | { t: 'assistant'; id: string; blocks: ChatBlock[] }
  | { t: 'tool-result'; toolId: string; text: string; error: boolean }
  | ChatPermission
  /** A resumed session's past messages, shown above everything live; `note` says what is missing. */
  | { t: 'history'; events: ChatEvent[]; earlier: boolean; note: string | null }
  | { t: 'permission-done'; req: string; decision: 'allow' | 'deny' | 'always' }
  | { t: 'busy'; busy: boolean }
  | { t: 'result'; ok: boolean; ms: number; error: string | null }
  /** UNDO-1: the turn of prompt `id` changed files. */
  | { t: 'turn-files'; id: string; files: number }
  | { t: 'mode'; mode: PermissionMode }
  | { t: 'error'; text: string }
  | { t: 'exit' };

export interface ChatPermission {
  t: 'permission';
  req: string;
  tool: string;
  input: Record<string, unknown>;
  reason: string | null;
  canAlways: boolean;
  /** What "Always allow" would save, when it is offered. */
  always: AlwaysRule[];
  /** Why this deserves a second look (core/risk.ts). */
  risk: string[];
  /** Not to be approved with a single keystroke: risky, or the CLI says so. */
  careful: boolean;
  /** Write: the file that is there now; text null when it can't be compared (too big, binary). */
  overwrites: { text: string | null } | null;
}

export interface ChatAnswer {
  decision: 'allow' | 'deny' | 'always';
  /** Deny: what to tell Claude instead. */
  message?: string;
  /** AskUserQuestion: question text -> chosen label(s). */
  answers?: Record<string, string>;
}

export interface OpenClaude {
  cwd: string;
  /** Extra args, e.g. ["--resume", id]. */
  args?: string[];
  /** First prompt; long or multi-line prompts are pasted once Claude is ready. */
  prompt?: string;
  /** Work item to join; left out: the folder's active one (WIP-1); null: none. */
  item?: string | null;
  phase?: string | null;
  title?: string;
  /** CHAT-1: open as a terminal even when chats are the default. */
  terminal?: boolean;
}

/** FIND-1: a place in an artifact. */
export interface DocHit {
  item: string;
  key: string;
  rel: string;
  /** 0-based source line. */
  line: number;
  snippet: Snippet;
}
/** FIND-1: a session in which it was said. */
export interface ChatHit {
  id: string;
  name: string;
  key: string | null;
  cwd: string;
  at: string;
  live: boolean;
  hits: Array<{ who: 'me' | 'claude'; snippet: Snippet }>;
}

export interface UndoPreview {
  files: FileChange[];
  now: string;
  /** Other sessions at work in the same folder: their changes go too. */
  others: string[];
}

/** HIST-1: an older version of an artifact, against what is there now. */
export interface DocVersion {
  rows: DiffRow[];
  html: string;
  /** The artifact isn't in the repo any more. */
  gone: boolean;
  same: boolean;
}

export interface PaneDoc {
  rel: string;
  name: string;
  changed: boolean;
}

export interface OpenedDoc {
  rel: string;
  html: string;
  title: string | null;
  headings: Heading[];
  meta: Array<[string, string]>;
  /** Source line ranges of blocks that changed since I last read the doc. */
  changedLines: number[];
  /** True when I had read an older version (so highlights mean something). */
  hadRead: boolean;
  /** Lines and approx. tokens, with the budget for spec.md / testplan.md (COCKPIT-3). */
  size: DocSize;
}

export interface ProjectFolder {
  name: string;
  path: string;
}

/** An app a code file can open with. `cmd` is what the setting stores. */
export interface EditorApp {
  cmd: string;
  name: string;
}

export interface Settings {
  projectsRoot: string;
  notify: boolean;
  /** The default app for code files ("Open with"): '' asks each time, 'system' is the Windows default app, else a program. */
  editor: string;
  /** IDE-1: how many specs and sessions may ask or work at once before the quiet line turns red. */
  wipLimit: number;
  /** CHAT-1: how Claude sessions open: as a chat (default) or as a terminal. */
  sessionUi?: 'chat' | 'terminal';
  /** The permission mode new Claude sessions start in; left out: auto. */
  startMode?: PermissionMode;
}

/** IDE-5: a spec-kit feature folder that isn't an item yet. */
export interface SpecKitFound {
  repo: string;
  /** "specs/004-rss" */
  dir: string;
  title: string;
  note: string;
}

export interface IntakePreview {
  key: string;
  title: string;
  fromJira: boolean;
}

export interface OverviewView extends Overview {
  repo: string;
  next: NextStep | null;
  /** "## Next" and "## Open questions" of handoff.md, as HTML (sanitized by the renderer). */
  handoff: { rel: string; next: string | null; open: string | null } | null;
  /** The work item's own docs (relative to the repo). */
  docs: string[];
  /** HIST-1: artifacts that were there once and can be brought back. */
  lost: string[];
  /** What the work item is about: spec "In short", or the ticket when there is no spec. HTML is sanitized by the renderer. */
  brief: {
    source: 'spec' | 'ticket' | 'none';
    rel: string | null;
    summaryHtml: string | null;
    criteriaHtml: string | null;
    requirements: number | null;
  };
  /** VIEW-1: title and first line of each doc (task.md left out), oldest first. */
  gists: Array<{ rel: string; name: string; title: string; gist: string }>;
  /** COCKPIT-7: spec, the agent's docs, my checks and my own steps, in one row. */
  strip: StripStep[];
  /** Whose turn it is, in one line. */
  headline: Headline;
  /** My checklist in verify.md. */
  checks: Check[];
  /** steps.yaml couldn't be read: why. */
  stepsError: string | null;
  stepsFile: string;
  /** The workflow this item runs (.work/<KEY>/workflow.md), with my report. */
  workflow: WorkflowView | null;
}

/** A workflow file I can pick, edit and run. */
export interface WorkflowFile {
  id: string;
  file: string;
  /** mine: the data folder, for every repo. repo: <repo>/.work/workflows, wins on the same id. */
  scope: 'mine' | 'repo';
  wf: Workflow | null;
  /** Why the file couldn't be read. */
  error: string | null;
  autonomy: string;
}

export interface WorkflowView extends WorkflowStatus {
  /** The snapshot the agent follows. */
  rel: string;
  /** Cockpit is re-running the check commands right now. */
  verifying: boolean;
  /** SAFE-1: the check commands are not what I agreed to; none runs until I say so. */
  approval: CheckApproval | null;
  /** Where the commands run. */
  folder: string;
}

/** A code reference in a doc, as the renderer found it. */
export interface RefQuery {
  path: string;
  symbol: string | null;
  line: number | null;
}

export interface ResolvedRef {
  rel: string;
  line: number | null;
}

export interface DiffView {
  files: DiffFile[];
  note: string | null;
  base: string;
  /** Commits on the branch that the base doesn't have; 0 means: only uncommitted changes. */
  ahead: number;
  /** Changed file → where the work item's docs talk about it. */
  mentions: Record<string, Mention[]>;
  /** 'next': only what isn't committed yet (what a commit would take); 'branch': everything vs base. */
  scope: DiffScope;
  /** Files not committed yet (without .work/): what the proposed commit holds. */
  pending: number;
  /** How many of them the commit takes: without the ones I left out. */
  chosen: number;
  /** GIT-1: changes I threw away and can bring back, newest first. */
  discarded: Array<{ id: string; at: string; paths: string[] }>;
  /** SEC-1: possible secrets in what isn't committed yet. */
  secrets: SecretsView | null;
}

export type DiffScope = 'next' | 'branch';

/** The proposed commit's drafted message, for the changes it was drafted from. */
export interface CommitDraft {
  message: string | null;
  /** The changes moved on since the draft: it may no longer fit. */
  stale: boolean;
  /** SEC-1: possible secrets, so nothing was sent; their token approves a draft. */
  secrets?: SecretsView;
  /** Why there is no message (claude not reachable, nothing to commit…). */
  error?: string;
}

export interface DetailView extends Detail {
  front: TaskFront;
  repo: string;
}

/** Plan limits as last reported, and whether Cockpit's status line (their source) is set. */
export interface LimitsView {
  limits: RateLimits | null;
  /** 'other': the user has their own status line, so limits stay unknown. 'off': not set up (tests). */
  statusLine: 'installed' | 'already' | 'other' | 'unreadable' | 'off';
}

export interface UsageView extends LimitsView {
  summary: UsageSummary;
}

export type MainEvent =
  | { kind: 'board'; board: BoardView }
  | { kind: 'pty-data'; tab: string; data: string }
  | { kind: 'pty-exit'; tab: string; code: number }
  | { kind: 'chat'; tab: string; ev: ChatEvent; n: number }
  | { kind: 'tab-opened'; info: TabInfo; focus: boolean }
  | { kind: 'focus-tab'; tab: string }
  | { kind: 'doc'; item: string; rel: string }
  | { kind: 'diff-changed'; item: string }
  | { kind: 'step-ended'; item: string; session: string; phase: string | null; name: string }
  /** A step ended with code not committed: a commit is proposed for review. */
  | { kind: 'commit-proposed'; item: string; files: number }
  | { kind: 'toast'; text: string }
  | { kind: 'last-sessions'; list: LastSession[] }
  | { kind: 'limits'; view: LimitsView }
  /** Exit was chosen while sessions run: ask, then answer with exitAnswer. */
  | { kind: 'confirm-exit'; text: string }
  /** Something failed; it is in errors.log. `note`: a whole sentence, shown as it is. */
  | { kind: 'error'; text: string; note?: boolean }
  | { kind: 'zoom'; factor: number }
  | { kind: 'marrow'; view: MarrowView }
  /** LIVE-4: a changed window is ready; answer with swapReady once I am not in the middle of something. */
  | { kind: 'swap' };

/** This app as something that changes itself (COCKPIT-12). */
export interface MarrowView {
  name: string;
  /** ISO time. */
  born: string;
  /** Started as the untouched starter: nothing is watched. */
  asBorn: boolean;
  source: string;
  status: 'idle' | 'checking' | 'failed' | 'restart' | 'changed';
  note: string | null;
}

export interface MarrowChange {
  hash: string;
  at: string;
  text: string;
}

/** What the preload script exposes as `window.cockpit`. */
export interface CockpitApi {
  on(cb: (e: MainEvent) => void): void;
  board(): Promise<BoardView>;
  settings(): Promise<Settings>;
  setSettings(s: Partial<Settings>): Promise<Settings>;
  projects(filter?: string): Promise<ProjectFolder[]>;
  limits(): Promise<LimitsView>;
  usage(): Promise<UsageView>;

  // terminals
  openClaude(o: OpenClaude): Promise<TabInfo>;
  openShell(cwd: string): Promise<TabInfo>;
  write(tab: string, data: string): void;
  // chats (CHAT-1)
  /** The chat so far; `from` is the number of the first event in it. */
  chatLog(tab: string): Promise<{ from: number; events: ChatEvent[] }>;
  chatSend(tab: string, text: string): Promise<void>;
  chatInterrupt(tab: string): Promise<void>;
  chatAnswer(tab: string, req: string, answer: ChatAnswer): Promise<void>;
  chatMode(tab: string, mode: PermissionMode): Promise<void>;
  /** Closes the chat and resumes the same session in a terminal. */
  chatToTerminal(tab: string): Promise<TabInfo | null>;
  resize(tab: string, cols: number, rows: number): void;
  isRunning(tab: string): Promise<boolean>;
  closeTab(tab: string): Promise<void>;
  sendPrompt(tab: string, text: string): Promise<void>;
  resume(session: string, focus?: boolean): Promise<TabInfo | null>;
  /** FIND-1. searchChats gives null when a newer search took over. */
  searchDocs(q: string): Promise<DocHit[]>;
  searchChats(q: string): Promise<ChatHit[] | null>;
  /** LAST-1: sessions that were open when Marrow closed, still on offer. */
  lastSessions(): Promise<LastSession[]>;
  forgetLast(ids: string[]): Promise<void>;
  tabs(): Promise<TabInfo[]>;

  // work items
  startStep(item: string, prompt?: string): Promise<TabInfo | null>;
  /** TICK-2: create .work/<KEY>/ticket.md if missing and open it in the editor. */
  addTicket(item: string): Promise<void>;
  phaseDone(item: string, note?: string): Promise<boolean>;
  moveTo(item: string, phase: string, note?: string): Promise<boolean>;
  moveCard(card: string, lane: Lane): Promise<void>;
  /** The work item a new session in this folder joins (its worktree, or the repo's one open item). */
  itemIn(folder: string): Promise<string | null>;
  /** Parallel work: the item gets its own worktree and branch next to the repo. */
  ownWorktree(item: string): Promise<{ ok: boolean; folder?: string; error?: string }>;
  attach(session: string, item: string): Promise<void>;
  detach(session: string): Promise<void>;
  rename(session: string, name: string): Promise<void>;
  archive(item: string): Promise<boolean>;
  cancel(item: string, note?: string): Promise<boolean>;
  restore(item: string): Promise<void>;
  parkedDone(item: string): Promise<boolean>;
  archiveView(): Promise<ArchiveView>;
  detail(item: string): Promise<DetailView | null>;
  continueItem(item: string): Promise<TabInfo | null>;
  previewIntake(repo: string, text: string, title: string): Promise<IntakePreview | null>;
  intake(o: { text: string; title: string; repo: string; gitignore: boolean; workflow?: string | null }): Promise<{ ok: boolean; error?: string; item?: string; key?: string }>;
  /** Looks for .work folders the board doesn't know yet (also runs by itself). */
  discover(): Promise<void>;
  /** IDE-5: spec-kit features in the projects folder that aren't items yet. */
  specKitFeatures(): Promise<SpecKitFound[]>;
  /** IDE-5: makes a spec-kit feature an item that reads its specs/<dir>/ folder. */
  openSpecKit(repo: string, dir: string): Promise<{ ok: boolean; error?: string; item?: string; key?: string }>;
  logNote(item: string, text: string): Promise<void>;
  clipboardRead(): Promise<string>;
  clipboardWrite(text: string): Promise<void>;

  // docs pane
  paneDocs(item: string): Promise<PaneDoc[]>;
  docHistory(item: string, rel: string): Promise<{ versions: Version[]; canRestore: boolean }>;
  docVersion(item: string, rel: string, id: string): Promise<DocVersion | null>;
  restoreDoc(item: string, rel: string, id: string): Promise<boolean>;
  /** UNDO-1: what undoing the turn of a prompt would do; null when there is no snapshot. */
  chatUndoPreview(tab: string, id: string): Promise<UndoPreview | null>;
  chatUndo(tab: string, id: string, now: string): Promise<{ ok: boolean; error?: string; back?: string }>;
  readDoc(item: string, rel: string): Promise<OpenedDoc | null>;
  markRead(item: string, rel: string): Promise<void>;
  why(item: string, rel: string, line: string, section: string | null): Promise<WhyAnswer | null>;
  diff(item: string, scope?: DiffScope, excluded?: string[]): Promise<DiffView>;
  /** GIT-1: throws a pending change away, with a copy kept for a week; undiscard brings it back. */
  discard(item: string, paths: string[]): Promise<{ ok: boolean; error?: string; id?: string }>;
  undiscard(item: string, id: string): Promise<{ ok: boolean; error?: string }>;
  /** The drafted message; `redraft` asks Claude again even if the draft still fits. */
  commitDraft(item: string, redraft?: boolean, approved?: string, excluded?: string[]): Promise<CommitDraft>;
  /** Commits all that isn't committed yet in the work item's repo (.work/ stays out). */
  commit(item: string, message: string, approved?: string, excluded?: string[]): Promise<{ ok: boolean; error?: string; hash?: string; secrets?: SecretsView | null }>;
  overview(item: string): Promise<OverviewView | null>;
  /** Runs one of my own steps (steps.yaml) in a new Claude tab. */
  runStep(item: string, id: string): Promise<TabInfo | null>;
  addCheck(item: string, text: string): Promise<void>;
  toggleCheck(item: string, line: number, done: boolean): Promise<void>;
  /** Opens steps.yaml (the repo's, else the data folder's) in the default app. */
  editSteps(item: string): Promise<void>;
  /** Workflows for a repo: mine and the repo's own (repo wins on the same id). */
  workflows(repo?: string): Promise<WorkflowFile[]>;
  /** Writes a workflow from the editor; a new one gets a file named after it. */
  saveWorkflow(o: { file: string | null; scope: 'mine' | 'repo'; repo?: string; wf: Workflow }): Promise<{ ok: boolean; file?: string; error?: string }>;
  deleteWorkflow(file: string): Promise<boolean>;
  /** Snapshots the workflow into the item and starts it in a new Claude tab. */
  runWorkflow(item: string, file: string): Promise<TabInfo | null>;
  /** Re-runs the check commands of the item's workflow; `approved` pins the commands with that hash first. */
  verifyWorkflow(item: string, approved?: string): Promise<void>;
  resolveRefs(item: string, refs: RefQuery[]): Promise<Array<ResolvedRef | null>>;
  /** Opens a file of the item's repo at a line, with `using` (from editorApps) or else my default app. */
  openInEditor(item: string, rel: string, line: number | null, using?: string): Promise<void>;
  /** My default app's name; null: none chosen, Marrow asks. */
  editorName(): Promise<string | null>;
  /** "Open with": the editors on this PC, a program I picked, the Windows default app. */
  editorApps(): Promise<EditorApp[]>;
  /** Lets me pick a program (.exe/.cmd) to open code files with; null when cancelled. */
  pickEditor(): Promise<EditorApp | null>;
  watchDiff(item: string | null): void;
  openExternal(url: string): Promise<void>;
  showFile(item: string, rel: string): Promise<void>;

  // the app's shell
  /** The question is on screen (main stops waiting for a sign of life). */
  exitAsked(): void;
  exitAnswer(ok: boolean): void;
  /** One step in (1) or out (-1); 0 is 100%. */
  zoom(dir: number): void;
  reportError(where: string, message: string, stack: string): void;
  showErrorLog(): Promise<void>;
  /** What a terminal printed lately, for a window that had to reload. */
  ptyBacklog(tab: string): Promise<string>;

  // this marrow (COCKPIT-12)
  /** null: started from the repo, not a marrow. */
  marrow(): Promise<MarrowView | null>;
  /** Changes since birth, newest first. */
  marrowChanges(): Promise<MarrowChange[]>;
  marrowDiff(hash: string): Promise<string>;
  marrowUndo(hash: string): Promise<{ ok: boolean; error?: string }>;
  /** Restarts into the waiting version; gives the question to ask first when that would end something. */
  marrowRestart(sure: boolean): Promise<string | null>;
  openSource(): Promise<void>;
  /** The page is up and works. */
  windowUp(): void;
  swapReady(): void;
}
