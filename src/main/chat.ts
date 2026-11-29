import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { quietEnv } from '../core/privacy';
import { applyHookEvent, type HookInput, type StatusFile } from '../core/status';
import type { ChatAnswer, ChatBlock, ChatEvent, PermissionMode } from '../shared/api';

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

export interface ChatHost {
  dataDir: string;
  claudePath: string;
  queryFn: () => Promise<QueryFn>;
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

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((c: any) => (c?.type === 'text' ? c.text : '')).filter(Boolean).join('\n')
      : '';

let counter = 0;
const rid = () => `r${Date.now().toString(36)}${(counter++).toString(36)}`;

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
  private waiting = new Map<string, { resolve: (r: any) => void; input: Record<string, unknown>; suggestions: unknown[] | undefined }>();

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
    const id = this.sessionId;
    if (!id) return void this.early.push([event, extra]);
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
    const next = applyHookEvent(read(liveFile) ?? read(closedFile), { session_id: id, hook_event_name: event, cwd: this.cwd, ...extra }, this.env, new Date().toISOString());
    if (!next) return;
    const write = (file: string) => {
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      renameSync(tmp, file);
    };
    try {
      if (next.status === 'ended') {
        mkdirSync(closed, { recursive: true });
        write(closedFile);
        rmSync(liveFile, { force: true });
      } else {
        mkdirSync(live, { recursive: true });
        write(liveFile);
        rmSync(closedFile, { force: true });
      }
    } catch {
      /* the board catches up with the next event */
    }
  }

  async start(firstPrompt: string | null, mode: PermissionMode): Promise<void> {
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
        canUseTool: (tool: string, input: Record<string, unknown>, o: { signal: AbortSignal; suggestions?: unknown[]; decisionReason?: string; toolUseID: string }) =>
          new Promise((resolve) => {
            const req = rid();
            this.waiting.set(req, { resolve, input, suggestions: o.suggestions });
            o.signal?.addEventListener('abort', () => this.settle(req, { decision: 'deny', message: 'Interrupted' }));
            this.push({ t: 'permission', req, tool, input, reason: o.decisionReason ?? null, canAlways: !!o.suggestions?.length });
            this.status('Notification', { message: `Claude needs your permission to use ${tool}` });
          }),
      },
    });
    if (firstPrompt) this.send(firstPrompt);
    void this.pump();
  }

  send(text: string): void {
    if (!this.alive || !text.trim()) return;
    this.push({ t: 'user', id: rid(), text });
    this.setBusy(true);
    this.inbox.push(text);
    // The hook writes this too; writing it here keeps a chat exact even without the hook.
    this.status('UserPromptSubmit', { prompt: text });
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
    if (a.decision === 'deny') w.resolve({ behavior: 'deny', message: a.message?.trim() || 'The user said no.' });
    else
      w.resolve({
        behavior: 'allow',
        updatedInput: a.answers ? { ...w.input, answers: a.answers } : w.input,
        ...(a.decision === 'always' && w.suggestions?.length ? { updatedPermissions: w.suggestions } : {}),
      });
    this.push({ t: 'permission-done', req, decision: a.decision });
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
          this.push({ t: 'init', sessionId: m.session_id, commands: [...new Set([...(m.slash_commands ?? []), ...(m.skills ?? [])])], model: m.model ?? '', cwd: m.cwd ?? this.cwd });
        } else if (m.type === 'stream_event') {
          const e = m.event;
          if (e?.type === 'message_start') streamId = e.message?.id ?? '';
          else if (e?.type === 'content_block_start') streamed.set(e.index, streamId);
          else if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && streamId) this.push({ t: 'delta', id: streamId, text: e.delta.text });
        } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
          const blocks: ChatBlock[] = [];
          for (const b of m.message?.content ?? []) {
            if (b.type === 'text' && b.text) blocks.push({ type: 'text', text: b.text });
            else if (b.type === 'thinking' && b.thinking) blocks.push({ type: 'thinking', text: b.thinking });
            else if (b.type === 'tool_use') blocks.push({ type: 'tool', id: b.id, name: b.name, input: b.input ?? {} });
          }
          if (blocks.length) this.push({ t: 'assistant', id: m.message?.id ?? rid(), blocks });
          if (m.error) this.push({ t: 'error', text: String(m.error) });
        } else if (m.type === 'user' && !m.parent_tool_use_id && Array.isArray(m.message?.content)) {
          for (const c of m.message.content) if (c?.type === 'tool_result') this.push({ t: 'tool-result', toolId: c.tool_use_id, text: textOf(c.content).slice(0, 20000), error: !!c.is_error });
        } else if (m.type === 'result') {
          this.push({ t: 'result', ok: m.subtype === 'success' && !m.is_error, ms: m.duration_ms ?? 0, error: m.subtype === 'success' ? null : (m.errors ?? []).join('\n') || m.subtype });
          this.setBusy(false);
          this.status('Stop');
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

export const chatAvailable = (claudePath: string) => !!process.env.COCKPIT_CHAT_STUB || existsSync(claudePath);
