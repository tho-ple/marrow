import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { HistoryFn, QueryFn, QueryLike } from './chat';

/**
 * The e2e tests' Claude for chats (COCKPIT_CHAT_STUB), speaking the SDK's message shapes.
 * "/ask" asks to run a command, "/question" asks a question, "/edit" edits a file,
 * "/slow" works until interrupted; "/tool <name> <json>" asks to use any tool, "/twice" asks two
 * things at once, "/questions" asks several; anything else is echoed as "stub got: …".
 */
export const stubQuery: QueryFn = ({ prompt, options }) => {
  const session = (options.resume as string | undefined) ?? randomUUID();
  const canUseTool = options.canUseTool as (t: string, i: Record<string, unknown>, o: unknown) => Promise<any>;
  let interrupted = false;
  let mode = options.permissionMode ?? 'default';
  const log = (text: string) => {
    const f = process.env.COCKPIT_STUB_LOG;
    if (f) appendFileSync(f, JSON.stringify({ session, prompt: text, ticket: options.env?.COCKPIT_TICKET ?? null, phase: options.env?.COCKPIT_PHASE ?? null, cwd: options.cwd, ui: 'chat' }) + '\n');
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const assistant = (content: unknown[]) => ({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { id: `msg_${randomUUID()}`, content } });
  const toolResult = (id: string, text: string) => ({ type: 'user', session_id: session, parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
  const result = () => ({ type: 'result', subtype: 'success', is_error: false, session_id: session, duration_ms: 5, result: '' });

  async function* turn(text: string): AsyncGenerator<any> {
    log(text);
    if (text === '/ask') {
      const id = `toolu_${randomUUID()}`;
      const r = await canUseTool('Bash', { command: 'echo hi', description: 'Say hi' }, { signal: new AbortController().signal, suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'echo:*' }], behavior: 'allow', destination: 'localSettings' }], toolUseID: id });
      if (r.behavior === 'allow') {
        yield assistant([{ type: 'tool_use', id, name: 'Bash', input: { command: 'echo hi', description: 'Say hi' } }]);
        yield toolResult(id, 'hi');
        yield assistant([{ type: 'text', text: 'Ran it.' }]);
      } else yield assistant([{ type: 'text', text: `Not running it: ${r.message}` }]);
    } else if (text === '/question') {
      const input = { questions: [{ question: 'Which export format?', header: 'Format', options: [{ label: 'CSV', description: 'Comma separated' }, { label: 'XLSX', description: 'Excel' }], multiSelect: false }] };
      const r = await canUseTool('AskUserQuestion', input, { signal: new AbortController().signal, toolUseID: 'q1' });
      yield assistant([{ type: 'text', text: r.behavior === 'allow' ? `You chose ${Object.values(r.updatedInput?.answers ?? {}).join(', ')}.` : 'No answer.' }]);
    } else if (text === '/questions') {
      const q = (question: string, options: string[], multiSelect: boolean) => ({ question, header: 'Q', options: options.map((label) => ({ label })), multiSelect });
      const r = await canUseTool('AskUserQuestion', { questions: [q('Colour?', ['Red', 'Blue'], false), q('Sizes?', ['S', 'M', 'L'], true)] }, { signal: new AbortController().signal, toolUseID: 'q2' });
      yield assistant([{ type: 'text', text: r.behavior === 'allow' ? `Answers: ${Object.values(r.updatedInput?.answers ?? {}).join('; ')}.` : 'No answer.' }]);
    } else if (text.startsWith('/tool ')) {
      const [, name, json] = /^\/tool (\S+) ([\s\S]*)$/.exec(text)!;
      const r = await canUseTool(name, JSON.parse(json), { signal: new AbortController().signal, suggestions: [{ type: 'addRules', rules: [{ toolName: name }], behavior: 'allow', destination: 'session' }], toolUseID: 't1' });
      yield assistant([{ type: 'text', text: r.behavior === 'allow' ? `Allowed ${name}, saved ${JSON.stringify(r.updatedPermissions ?? null)}.` : `Denied ${name}: ${r.message}` }]);
    } else if (text === '/twice') {
      const ask = (command: string) => canUseTool('Bash', { command }, { signal: new AbortController().signal, toolUseID: command });
      const [a, b] = await Promise.all([ask('echo one'), ask('echo two')]);
      yield assistant([{ type: 'text', text: `One ${a.behavior}, two ${b.behavior}.` }]);
    } else if (text.startsWith('/write ')) {
      // Really changes a file, for what depends on the working tree.
      const [file, ...words] = text.slice(7).split(' ');
      const body = words.join(' ');
      writeFileSync(`${options.cwd}/${file}`, body);
      yield assistant([{ type: 'text', text: `Wrote ${file}.` }]);
    } else if (text === '/edit') {
      const id = `toolu_${randomUUID()}`;
      yield assistant([{ type: 'tool_use', id, name: 'Edit', input: { file_path: `${options.cwd}/src/export.ts`, old_string: 'const rows = [];', new_string: 'const rows = stream(orders);' } }]);
      yield toolResult(id, 'The file has been updated.');
      yield assistant([{ type: 'text', text: 'Edited **src/export.ts**: rows stream now.' }]);
    } else if (text === '/slow') {
      for (let i = 0; i < 100 && !interrupted; i++) await sleep(50);
      yield assistant([{ type: 'text', text: interrupted ? 'Interrupted.' : 'Slow done.' }]);
    } else {
      const reply = `stub got: ${text} (mode ${mode})`;
      const id = `msg_${randomUUID()}`;
      yield { type: 'stream_event', session_id: session, parent_tool_use_id: null, event: { type: 'message_start', message: { id } } };
      yield { type: 'stream_event', session_id: session, parent_tool_use_id: null, event: { type: 'content_block_start', index: 0 } };
      for (const part of reply.match(/.{1,8}/g) ?? []) yield { type: 'stream_event', session_id: session, parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } } };
      yield { type: 'assistant', session_id: session, parent_tool_use_id: null, message: { id, content: [{ type: 'text', text: reply }] } };
    }
    yield result();
  }

  async function* run(): AsyncGenerator<any> {
    yield { type: 'system', subtype: 'init', session_id: session, slash_commands: ['compact', 'clear'], skills: ['spec', 'build', 'continue', 'handoff'], model: 'stub', cwd: options.cwd, permissionMode: mode };
    for await (const m of prompt) {
      interrupted = false;
      yield* turn(String(m.message.content));
    }
  }

  const gen = run();
  const q: QueryLike = {
    [Symbol.asyncIterator]: () => gen,
    interrupt: async () => void (interrupted = true),
    setPermissionMode: async (m: string) => void (mode = m),
    close: () => void gen.return(undefined),
  };
  return q;
};

/** The transcript of a resumed session: COCKPIT_STUB_HISTORY, a JSON file of SDK messages; slow or missing on demand. */
export const stubHistory: HistoryFn = async () => {
  await new Promise((r) => setTimeout(r, Number(process.env.COCKPIT_STUB_HISTORY_MS ?? 0)));
  const f = process.env.COCKPIT_STUB_HISTORY;
  return f ? JSON.parse(readFileSync(f, 'utf8')) : [];
};
