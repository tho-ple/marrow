import type { ChatBlock, ChatEvent } from '../shared/api';

/**
 * The SDK's messages as chat events: live ones, and those of a resumed session's transcript
 * (getSessionMessages), which the SDK doesn't replay.
 */

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((c: any) => (c?.type === 'text' ? c.text : '')).filter(Boolean).join('\n')
      : '';

/** An assistant message's blocks, or a user message's tool results; nothing for the rest. */
export function messageEvents(m: any, newId: () => string): ChatEvent[] {
  if (m.parent_tool_use_id) return [];
  const content = m.message?.content;
  if (m.type === 'assistant') {
    const blocks: ChatBlock[] = [];
    for (const b of Array.isArray(content) ? content : []) {
      if (b.type === 'text' && b.text) blocks.push({ type: 'text', text: b.text });
      else if (b.type === 'thinking' && b.thinking) blocks.push({ type: 'thinking', text: b.thinking });
      else if (b.type === 'tool_use') blocks.push({ type: 'tool', id: b.id, name: b.name, input: b.input ?? {} });
    }
    return blocks.length ? [{ t: 'assistant', id: m.message?.id ?? newId(), blocks }] : [];
  }
  if (m.type === 'user' && Array.isArray(content)) return content.filter((c: any) => c?.type === 'tool_result').map((c: any) => ({ t: 'tool-result', toolId: c.tool_use_id, text: textOf(c.content).slice(0, 20000), error: !!c.is_error }));
  return [];
}

/** Claude Code's own commands: they say nothing about the conversation. */
const OWN = new Set('clear compact config context cost doctor exit fast help hooks ide login logout mcp memory model permissions plugin quit rename resume status statusline terminal-setup theme usage vim'.split(' '));

/** What I typed, as the live chat shows it; null for what Claude Code put there itself. */
export function promptText(content: unknown): string | null {
  let s = textOf(content).replace(/<(system-reminder|local-command-caveat|ide_[a-z_]+)>[\s\S]*?<\/\1>/g, '').trim();
  const cmd = /^<command-(?:name|message|args)>[\s\S]*?<command-name>\/?([^<]*)<\/command-name>|^<command-name>\/?([^<]*)<\/command-name>/.exec(s);
  if (cmd) {
    const name = (cmd[1] ?? cmd[2]).trim();
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(s)?.[1].trim();
    return OWN.has(name) ? null : `/${name}${args ? ` ${args}` : ''}`;
  }
  const bash = /^<bash-input>([\s\S]*?)<\/bash-input>/.exec(s);
  if (bash) return `! ${bash[1]}`;
  if (/^<(local-command-|bash-std|task-notification|user-prompt-submit-hook|new-diagnostics|teammate-message)/.test(s)) return null;
  if (/^(\[Request interrupted by user|Caveat: The messages below|This session is being continued from a previous conversation|Base directory for this skill:|Stop hook feedback:|\[SYSTEM NOTIFICATION)/.test(s)) return null;
  const images = Array.isArray(content) ? content.filter((c: any) => c?.type === 'image').length : 0;
  if (images) s = `${s}${s ? '\n' : ''}${Array(images).fill('[image]').join(' ')}`;
  return s || null;
}

/** What already happened live, so that a transcript read late doesn't show it twice. */
export interface Live {
  prompts: string[];
  /** Assistant message ids and tool ids. */
  ids: Set<string>;
}

export function liveOf(log: readonly ChatEvent[]): Live {
  const live: Live = { prompts: [], ids: new Set() };
  for (const e of log) {
    if (e.t === 'user') live.prompts.push(e.text.trim());
    else if (e.t === 'delta') live.ids.add(e.id);
    else if (e.t === 'assistant') {
      live.ids.add(e.id);
      for (const b of e.blocks) if (b.type === 'tool') live.ids.add(b.id);
    }
  }
  return live;
}

/** Past messages as events, oldest first: the newest `max` within `maxChars`, from a prompt on. */
export function historyEvents(messages: readonly any[], live: Live, newId: () => string, max = 600, maxChars = 1_500_000): { events: ChatEvent[]; earlier: boolean } {
  const all: ChatEvent[] = [];
  for (const m of messages) {
    if (!m || m.parent_tool_use_id) continue;
    const prompt = m.type === 'user' ? promptText(m.message?.content) : null;
    if (prompt) all.push({ t: 'user', id: newId(), text: prompt });
    all.push(...messageEvents(m, newId));
  }
  // The end of the transcript may already be this session's: walk back over what came live.
  const prompts = [...live.prompts];
  for (let last = all.at(-1); last; last = all.at(-1)) {
    const n = last.t === 'user' ? prompts.lastIndexOf(last.text) : -1;
    if (n >= 0) prompts.splice(n, 1);
    else if (!((last.t === 'assistant' && live.ids.has(last.id)) || (last.t === 'tool-result' && live.ids.has(last.toolId)))) break;
    all.pop();
  }
  let from = all.length;
  for (let chars = 0; from > 0 && all.length - from < max; from--) {
    chars += JSON.stringify(all[from - 1]).length;
    if (chars > maxChars) break;
  }
  if (from > 0) {
    const prompt = all.findIndex((e, i) => i >= from && e.t === 'user');
    if (prompt >= 0) from = prompt;
  }
  return { events: all.slice(from), earlier: from > 0 };
}
