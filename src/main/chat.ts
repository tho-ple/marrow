import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { historyEvents, liveOf, messageEvents } from '../core/chatEvents';
import { describeUpdates } from '../core/permissionText';
import { Checkpoints, type FileChange } from '../core/checkpoints';
import { quietEnv } from '../core/privacy';
import { assessRisk, normalizePath } from '../core/risk';
import { applyHookEvent, type HookInput, type StatusFile } from '../core/status';
import type { ChatAnswer, ChatEvent, ChatPermission, PermissionMode } from '../shared/api';

/**
 * CHAT-1: a Claude session as a chat, the way t3code shows one. It drives the same Claude Code
 * CLI as the terminal (the Agent SDK with pathToClaudeCodeExecutable), so the user's login, skills,
 * slash commands and hooks are the same. Marrow writes the session's status file from the SDK's
 * events itself, so Input, the glance and the steps work as with a terminal session, including a
 * permission request, which in headless mode raises no hook.
 */

/** The part of the SDK's query() that Marrow uses; the test stub implements the same. */
export interface QueryLike extends AsyncIterable<any> {
  interrupt(): Promise<unknown>;
  setPermissionMode(mode: string): Promise<void>;
  close?(): void;
}
export type QueryFn = (o: { prompt: AsyncIterable<any>; options: Record<string, any> }) => QueryLike;
/** The SDK's getSessionMessages: a session's past messages, read from its local transcript. */
export type HistoryFn = (sessionId: string) => Promise<unknown[]>;

export interface ChatHost {
  dataDir: string;
  claudePath: string;
  queryFn: () => Promise<QueryFn>;
  historyFn: () => Promise<HistoryFn>;
  emit: (tab: string, ev: ChatEvent, n: number) => void;
  exited: (tab: string, sessionId: string | null) => void;
}

/** An async iterable I can push user messages into: the SDK's streaming input. */
class Inbox implements AsyncIterable<any> {
  private queue: any[] = [];
  private wake: (() => void) | null = null;
  private done = false;
  push(text: string): void {
    this.queue.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null });
    this.wake?.();
  }
  end(): void {
    this.done = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.queue.length) yield this.queue.shift();
      if (this.done) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

let counter = 0;
const rid = () => `r${Date.now().toString(36)}${(counter++).toString(36)}`;

const MAX_BEFORE = 200_000;

/** The file a Write would replace, for the card's diff. Only a convenience: any trouble means no diff. */
function currentFile(file: unknown, cwd: string): ChatPermission['overwrites'] {
  if (typeof file !== 'string') return null;
  try {
    const p = normalizePath(file, { cwd, home: homedir() });
    // A network share could hang.
    if (p.startsWith('//')) return null;
    const st = statSync(p);
    if (!st.isFile()) return null;
    if (st.size > MAX_BEFORE) return { text: null };
    const text = readFileSync(p, 'utf8');
    return { text: text.includes('\0') ? null : text };
  } catch {
    return null;
  }
}

export class Chat {
  sessionId: string | null;
  alive = true;
  busy = false;
  readonly log: ChatEvent[] = [];
  /** Events so far: each has its number, so the renderer applies each once. */
  seq = 0;
  private inbox = new Inbox();
  private q: QueryLike | null = null;
  private abort = new AbortController();
  private waiting = new Map<string, { resolve: (r: any) => void; input: Record<string, unknown>; suggestions: unknown[] | undefined; canAlways: boolean }>();

  constructor(
    private host: ChatHost,
    readonly tab: string,
    readonly cwd: string,
    private env: Record<string, string>,
    resume: string | null,
  ) {
    this.sessionId = resume;
  }

  private push(ev: ChatEvent): void {
    this.log.push(ev);
    if (this.log.length > 5000) this.log.splice(0, this.log.length - 5000);
    this.host.emit(this.tab, ev, this.seq++);
  }

  /** The session's status file, written the way the hook writes it. */
  /** Status events from before the session had its id: written once init brings it. */
  private early: Array<[string, HookInput]> = [];

  private status(event: string, extra: HookInput = {}): void {
    if (!this.sessionId) return void this.early.push([event, extra]);
    this.statusQueue.push({ event, extra, at: new Date().toISOString(), tries: 0 });
    if (this.statusQueue.length === 1) this.writeStatus();
  }

  /**
   * In order, one at a time. Windows refuses the rename while the board has the file open, and the
   * board reads in this process: so a refused one is tried again after yielding. Giving up at once
   * lost the status, and a finished session looked at work for good.
   */
  private statusQueue: Array<{ event: string; extra: HookInput; at: string; tries: number }> = [];
  private writeStatus(): void {
    for (let q = this.statusQueue[0]; q; q = this.statusQueue[0]) {
      try {
        this.writeOne(q.event, q.extra, q.at);
      } catch {
        if (q.tries++ < 40) return void setTimeout(() => this.writeStatus(), 10 + q.tries * 5);
      }
      this.statusQueue.shift();
    }
  }

  private writeOne(event: string, extra: HookInput, at: string): void {
    const id = this.sessionId!;
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return;
    const live = path.join(this.host.dataDir, 'sessions');
    const closed = path.join(live, 'closed');
    const read = (f: string): StatusFile | null => {
      try {
        return JSON.parse(readFileSync(f, 'utf8')) as StatusFile;
      } catch {
        return null;
      }
    };
    const liveFile = path.join(live, `${id}.json`);
    const closedFile = path.join(closed, `${id}.json`);
    const next = applyHookEvent(read(liveFile) ?? read(closedFile), { session_id: id, hook_event_name: event, cwd: this.cwd, ...extra }, this.env, at);
    if (!next) return;
    const write = (file: string) => {
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      renameSync(tmp, file);
    };
    if (next.status === 'ended') {
      mkdirSync(closed, { recursive: true });
      write(closedFile);
      rmSync(liveFile, { force: true });
    } else {
      mkdirSync(live, { recursive: true });
      write(liveFile);
      rmSync(closedFile, { force: true });
    }
  }

  /** A resumed session's past. The SDK doesn't replay it; it is read next to the start, which never waits for it. */
  private async loadHistory(id: string): Promise<void> {
    let ev: ChatEvent;
    try {
      const messages = await (await this.host.historyFn())(id);
      const past = historyEvents(messages, liveOf(this.log), rid);
      ev = { t: 'history', ...past, note: past.events.length ? null : 'No earlier messages found' };
    } catch {
      ev = { t: 'history', events: [], earlier: false, note: 'Earlier messages could not be loaded' };
    }
    if (this.alive) this.push(ev);
  }

  async start(firstPrompt: string | null, mode: PermissionMode): Promise<void> {
    if (this.sessionId) void this.loadHistory(this.sessionId);
    const query = await this.host.queryFn();
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_')) env[k] = v;
    Object.assign(env, this.env);
    this.q = query({
      prompt: this.inbox,
      options: {
        cwd: this.cwd,
        pathToClaudeCodeExecutable: this.host.claudePath,
        // The user's own settings, skills, slash commands and hooks, as in the terminal.
        settingSources: ['user', 'project', 'local'],
        env: quietEnv(env),
        resume: this.sessionId ?? undefined,
        permissionMode: mode,
        includePartialMessages: true,
        abortController: this.abort,
        canUseTool: (tool: string, input: Record<string, unknown>, o: { signal: AbortSignal; suggestions?: unknown[]; decisionReason?: string; toolUseID: string; defaultToNo?: boolean; suppressAlwaysAllowRule?: boolean }) =>
          new Promise((resolve) => {
            const req = rid();
            const risk = assessRisk(tool, input, { cwd: this.cwd, home: homedir() });
            // Offered only for what isn't risky and what the card can put in words.
            const always = risk.length || o.suppressAlwaysAllowRule ? null : describeUpdates(o.suggestions, this.cwd);
            this.waiting.set(req, { resolve, input, suggestions: o.suggestions, canAlways: !!always });
            o.signal?.addEventListener('abort', () => this.settle(req, { decision: 'deny', message: 'Interrupted' }));
            this.push({
              t: 'permission', req, tool, input, reason: o.decisionReason ?? null,
              canAlways: !!always, always: always ?? [], risk, careful: risk.length > 0 || !!o.defaultToNo,
              overwrites: tool === 'Write' ? currentFile(input.file_path, this.cwd) : null,
            });
            this.status('Notification', { message: `Claude needs your permission to use ${tool}` });
          }),
      },
    });
    if (firstPrompt) this.send(firstPrompt);
    void this.pump();
  }

  send(text: string): void {
    if (!this.alive || !text.trim()) return;
    const id = rid();
    this.push({ t: 'user', id, text });
    this.setBusy(true);
    // UNDO-1: the snapshot comes first, or Claude's first edit could be in it.
    this.sending = this.sending.then(() => this.snapshot(id)).then(() => this.inbox.push(text));
    // The hook writes this too; writing it here keeps a chat exact even without the hook.
    this.status('UserPromptSubmit', { prompt: text });
  }

  // ---------- undo a turn (UNDO-1) ----------

  private sending: Promise<void> = Promise.resolve();
  private points: Promise<Checkpoints | null> | null = null;
  /** The tree before each prompt, by the prompt's id. */
  private before = new Map<string, string>();
  private lastPrompt: string | null = null;
  /** The first prompt of the running turn: one sent while Claude works may join it. */
  private turnStart: string | null = null;

  private checkpoints(): Promise<Checkpoints | null> {
    return (this.points ??= Checkpoints.open(this.cwd, path.join(this.host.dataDir, 'checkpoints', this.tab)).catch(() => null));
  }
  private async snapshot(id: string): Promise<void> {
    // Nothing here may keep a prompt from being sent.
    try {
      const c = await this.checkpoints();
      const tree = c ? await c.take() : null;
      // Too big to snapshot: don't hold up every prompt for it.
      if (c && !tree) this.points = Promise.resolve(null);
      if (!tree) return;
      this.before.set(id, tree);
      this.lastPrompt = id;
      this.turnStart ??= id;
    } catch {
      /* this turn has no undo */
    }
  }
  /** A turn ended: how many files it changed, so the chat can offer to take them back. */
  private async countChanges(): Promise<void> {
    const id = this.turnStart ?? this.lastPrompt;
    this.turnStart = null;
    const p = id ? await this.undoPreview(id).catch(() => null) : null;
    if (id && p && p.files.length) this.push({ t: 'turn-files', id, files: p.files.length });
  }
  async undoPreview(id: string): Promise<{ files: FileChange[]; now: string } | null> {
    const c = await this.checkpoints();
    const then = this.before.get(id);
    const now = c && then ? await c.take() : null;
    const files = c && then && now ? await c.changes(then, now) : null;
    return files && now ? { files, now } : null;
  }
  /** `now` is the tree whose file list I saw. Returns an id that takes the undo back. */
  async undo(id: string, now: string): Promise<{ ok: boolean; error?: string; back?: string }> {
    if (this.busy) return { ok: false, error: 'Claude is working. Stop it first.' };
    const c = await this.checkpoints();
    const then = this.before.get(id);
    if (!c || !then) return { ok: false, error: 'There is no snapshot for this turn.' };
    const r = await c.restore(then, now);
    const back = rid();
    this.before.set(back, now);
    return { ...r, back };
  }

  private setBusy(b: boolean): void {
    if (this.busy === b) return;
    this.busy = b;
    this.push({ t: 'busy', busy: b });
  }

  answer(req: string, a: ChatAnswer): void {
    this.settle(req, a);
  }

  private settle(req: string, a: ChatAnswer): void {
    const w = this.waiting.get(req);
    if (!w) return;
    this.waiting.delete(req);
    // Whatever the page sends: no rule is saved for a request that doesn't offer it.
    const decision = a.decision === 'always' && !w.canAlways ? 'allow' : a.decision;
    if (decision === 'deny') w.resolve({ behavior: 'deny', message: a.message?.trim() || 'The user said no.' });
    else
      w.resolve({
        behavior: 'allow',
        updatedInput: a.answers ? { ...w.input, answers: a.answers } : w.input,
        ...(decision === 'always' ? { updatedPermissions: w.suggestions } : {}),
      });
    this.push({ t: 'permission-done', req, decision });
    // The rule may be a mode (accept edits): the pill says so too.
    if (decision === 'always') for (const u of w.suggestions as Array<{ type: string; mode?: string }>) if (u.type === 'setMode' && /^(default|acceptEdits|plan)$/.test(u.mode ?? '')) this.push({ t: 'mode', mode: u.mode as PermissionMode });
    if (this.waiting.size === 0) this.status('UserPromptSubmit');
  }

  async interrupt(): Promise<void> {
    for (const req of [...this.waiting.keys()]) this.settle(req, { decision: 'deny', message: 'Interrupted' });
    await this.q?.interrupt().catch(() => {});
  }

  async setMode(mode: PermissionMode): Promise<void> {
    await this.q?.setPermissionMode(mode).catch(() => {});
    this.push({ t: 'mode', mode });
  }

  close(): void {
    if (!this.alive) return;
    this.inbox.end();
    for (const req of [...this.waiting.keys()]) this.settle(req, { decision: 'deny', message: 'Session closed' });
    try {
      this.q?.close?.();
    } catch {
      /* already gone */
    }
    this.abort.abort();
  }

  private async pump(): Promise<void> {
    const streamed = new Map<number, string>(); // content block index -> message id, while streaming
    let streamId = '';
    try {
      for await (const m of this.q!) {
        if (m.type === 'system' && m.subtype === 'init') {
          const first = !this.sessionId;
          this.sessionId = m.session_id;
          if (first || this.log.every((e) => e.t !== 'init')) this.status('SessionStart');
          for (const [ev, extra] of this.early.splice(0)) this.status(ev, extra);
          // The mode Claude really started in: auto may not be available to everyone.
          if (['auto', 'default', 'acceptEdits', 'plan'].includes(m.permissionMode)) this.push({ t: 'mode', mode: m.permissionMode });
          this.push({ t: 'init', sessionId: m.session_id, commands: [...new Set([...(m.slash_commands ?? []), ...(m.skills ?? [])])], model: m.model ?? '', cwd: m.cwd ?? this.cwd });
        } else if (m.type === 'stream_event') {
          const e = m.event;
          if (e?.type === 'message_start') streamId = e.message?.id ?? '';
          else if (e?.type === 'content_block_start') streamed.set(e.index, streamId);
          else if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && streamId) this.push({ t: 'delta', id: streamId, text: e.delta.text });
        } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
          for (const ev of messageEvents(m, rid)) this.push(ev);
          if (m.error) this.push({ t: 'error', text: String(m.error) });
        } else if (m.type === 'user') {
          for (const ev of messageEvents(m, rid)) this.push(ev);
        } else if (m.type === 'result') {
          this.push({ t: 'result', ok: m.subtype === 'success' && !m.is_error, ms: m.duration_ms ?? 0, error: m.subtype === 'success' ? null : (m.errors ?? []).join('\n') || m.subtype });
          this.setBusy(false);
          this.status('Stop');
          void this.countChanges();
        }
      }
    } catch (e) {
      if (!this.abort.signal.aborted) this.push({ t: 'error', text: (e as Error).message });
    }
    this.alive = false;
    this.setBusy(false);
    this.push({ t: 'exit' });
    this.status('SessionEnd');
    this.host.exited(this.tab, this.sessionId);
  }
}

/** The real SDK, loaded once; or the stub for the e2e tests (COCKPIT_CHAT_STUB). */
export function sdkQuery(): () => Promise<QueryFn> {
  let fn: QueryFn | null = null;
  return async () => {
    if (fn) return fn;
    if (process.env.COCKPIT_CHAT_STUB) fn = (await import('./chatStub')).stubQuery;
    // A real dynamic import: the SDK is an ES module and stays outside the bundle.
    else fn = ((await (new Function('s', 'return import(s)') as (s: string) => Promise<any>)('@anthropic-ai/claude-agent-sdk')).query) as QueryFn;
    return fn!;
  };
}

export function sdkHistory(): () => Promise<HistoryFn> {
  return async () => {
    if (process.env.COCKPIT_CHAT_STUB) return (await import('./chatStub')).stubHistory;
    const sdk = await (new Function('s', 'return import(s)') as (s: string) => Promise<any>)('@anthropic-ai/claude-agent-sdk');
    // Without a folder it looks in all projects: a session may have been started from another one.
    return (id) => sdk.getSessionMessages(id);
  };
}

export const chatAvailable = (claudePath: string) => !!process.env.COCKPIT_CHAT_STUB || existsSync(claudePath);
