import type { Lane } from '../core/board';
import type { DiffFile } from '../core/diff';
import type { DocSize } from '../core/docsPane';
import type { Detail } from '../core/items';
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
import type { RunSummary, Workflow } from '../core/workflow';

export interface TabInfo {
  tab: string;
  kind: 'claude' | 'shell';
  title: string;
  cwd: string;
  item: string | null;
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

export interface Settings {
  projectsRoot: string;
  notify: boolean;
  /** Editor for code links; empty = Rider, found by itself. */
  editor: string;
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
  /** COCKPIT-8: the workflow run of this item, when one was started. */
  workflow: RunSummary | null;
  /** The workflows I can run here. */
  workflows: WorkflowInfo[];
}

/** A workflow file: the repo's (.work/workflows) or mine (the data folder's, for every repo). */
export interface WorkflowInfo {
  id: string;
  name: string;
  description: string;
  autonomy: 'automated' | 'semi';
  where: 'repo' | 'mine';
  file: string;
  /** The file doesn't parse: why. */
  error: string | null;
}

export interface WorkflowDoc {
  info: WorkflowInfo;
  /** null when the file doesn't parse; `text` then has what is there. */
  wf: Workflow | null;
  text: string;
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
}

export type DiffScope = 'next' | 'branch';

/** The proposed commit's drafted message, for the changes it was drafted from. */
export interface CommitDraft {
  message: string | null;
  /** The changes moved on since the draft: it may no longer fit. */
  stale: boolean;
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
  | { kind: 'tab-opened'; info: TabInfo; focus: boolean }
  | { kind: 'focus-tab'; tab: string }
  | { kind: 'doc'; item: string; rel: string }
  | { kind: 'diff-changed'; item: string }
  | { kind: 'step-ended'; item: string; session: string; phase: string | null; name: string }
  /** A step ended with code not committed: a commit is proposed for review. */
  | { kind: 'commit-proposed'; item: string; files: number }
  | { kind: 'toast'; text: string }
  | { kind: 'limits'; view: LimitsView };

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
  resize(tab: string, cols: number, rows: number): void;
  isRunning(tab: string): Promise<boolean>;
  closeTab(tab: string): Promise<void>;
  sendPrompt(tab: string, text: string): Promise<void>;
  resume(session: string): Promise<TabInfo | null>;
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
  archiveView(): Promise<ArchiveView>;
  detail(item: string): Promise<DetailView | null>;
  continueItem(item: string): Promise<TabInfo | null>;
  previewIntake(repo: string, text: string, title: string): Promise<IntakePreview | null>;
  intake(o: { text: string; title: string; repo: string; gitignore: boolean }): Promise<{ ok: boolean; error?: string; item?: string; key?: string }>;
  /** Looks for .work folders the board doesn't know yet (also runs by itself). */
  discover(): Promise<void>;
  logNote(item: string, text: string): Promise<void>;
  clipboardRead(): Promise<string>;
  clipboardWrite(text: string): Promise<void>;

  // docs pane
  paneDocs(item: string): Promise<PaneDoc[]>;
  readDoc(item: string, rel: string): Promise<OpenedDoc | null>;
  markRead(item: string, rel: string): Promise<void>;
  why(item: string, rel: string, line: string, section: string | null): Promise<WhyAnswer | null>;
  diff(item: string, scope?: DiffScope): Promise<DiffView>;
  /** The drafted message; `redraft` asks Claude again even if the draft still fits. */
  commitDraft(item: string, redraft?: boolean): Promise<CommitDraft>;
  /** Commits all that isn't committed yet in the work item's repo (.work/ stays out). */
  commit(item: string, message: string): Promise<{ ok: boolean; error?: string; hash?: string }>;
  overview(item: string): Promise<OverviewView | null>;
  /** Runs one of my own steps (steps.yaml) in a new Claude tab. */
  runStep(item: string, id: string): Promise<TabInfo | null>;
  addCheck(item: string, text: string): Promise<void>;
  toggleCheck(item: string, line: number, done: boolean): Promise<void>;
  /** Opens steps.yaml (the repo's, else the data folder's) in the default app. */
  editSteps(item: string): Promise<void>;
  /** COCKPIT-8: workflows for the item's repo (mine when no item). */
  workflows(item: string | null): Promise<WorkflowInfo[]>;
  readWorkflow(item: string | null, id: string): Promise<WorkflowDoc | null>;
  /** Writes the workflow; `was` is its id before a rename. */
  saveWorkflow(item: string | null, wf: Workflow, where: 'repo' | 'mine', was: string | null): Promise<{ ok: boolean; error?: string; id?: string }>;
  /** What the agent would get. */
  previewWorkflow(item: string | null, wf: Workflow): Promise<string>;
  /** Starts a run: copies the workflow into the item, a fresh run.json, a new Claude tab. */
  runWorkflow(item: string, id: string): Promise<TabInfo | null>;
  /** Lets a halted or stopped run go on: in its live session, else in a new one. */
  continueWorkflow(item: string): Promise<TabInfo | null>;
  resolveRefs(item: string, refs: RefQuery[]): Promise<Array<ResolvedRef | null>>;
  openInEditor(item: string, rel: string, line: number | null): Promise<void>;
  editorName(): Promise<string | null>;
  watchDiff(item: string | null): void;
  openExternal(url: string): Promise<void>;
  showFile(item: string, rel: string): Promise<void>;
}
