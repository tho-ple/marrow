import { describe, expect, it } from 'vitest';
import { historyEvents, liveOf, promptText } from './chatEvents';

let n = 0;
const id = () => `n${n++}`;
const user = (content: unknown) => ({ type: 'user', uuid: id(), session_id: 's', parent_tool_use_id: null, message: { role: 'user', content } });
const bot = (mid: string, ...content: unknown[]) => ({ type: 'assistant', uuid: id(), session_id: 's', parent_tool_use_id: null as string | null, message: { id: mid, content } });
const text = (t: string) => ({ type: 'text', text: t });
const none = { prompts: [], ids: new Set<string>() };
const brief = (r: ReturnType<typeof historyEvents>) => r.events.map((e) => (e.t === 'user' ? `> ${e.text}` : e.t === 'assistant' ? e.blocks.map((b) => (b.type === 'tool' ? b.name : b.text)).join('|') : e.t === 'tool-result' ? `= ${e.text}${e.error ? '!' : ''}` : e.t));

describe('history of a resumed chat', () => {
  it('maps prompts, answers and tools in order, without subagents and noise', () => {
    const r = historyEvents(
      [
        user('Make it stream'),
        bot('m1', { type: 'thinking', thinking: 'hm' }, text('On it')),
        bot('m1', { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }),
        user([{ type: 'tool_result', tool_use_id: 't1', content: [text('a.ts')], is_error: true }]),
        { ...bot('sub', text('subagent')), parent_tool_use_id: 't1' },
        user('<local-command-stdout>x</local-command-stdout>'),
        user('<command-name>/clear</command-name><command-args></command-args>'),
        user('<command-message>spec</command-message>\n<command-name>/spec</command-name>\n<command-args>K-1</command-args>'),
        user([text('[Request interrupted by user]')]),
        { type: 'system', message: { content: 'compact' } },
        user([text('Look'), { type: 'image', source: {} }]),
        bot('m2', text('Done')),
      ],
      none,
      id,
    );
    expect(brief(r)).toEqual(['> Make it stream', 'hm|On it', 'Bash', '= a.ts!', '> /spec K-1', '> Look\n[image]', 'Done']);
    expect(r.earlier).toBe(false);
    // Nothing that looks like live work.
    expect(r.events.every((e) => ['user', 'assistant', 'tool-result'].includes(e.t))).toBe(true);
  });

  it('leaves out what already came live, but not an equal earlier prompt', () => {
    const past = [user('go on'), bot('m1', text('went on'))];
    const live = liveOf([{ t: 'user', id: 'x', text: 'go on' }, { t: 'delta', id: 'm2', text: 'w' }]);
    expect(brief(historyEvents(past, live, id))).toEqual(['> go on', 'went on']);
    expect(brief(historyEvents([...past, user('go on')], live, id))).toEqual(['> go on', 'went on']);
    expect(brief(historyEvents([...past, user('go on'), bot('m2', text('w'))], live, id))).toEqual(['> go on', 'went on']);
  });

  it('keeps the newest, starting at a prompt', () => {
    const many = Array.from({ length: 50 }, (_, i) => [user(`p${i}`), bot(`m${i}`, text(`a${i}`))]).flat();
    const r = historyEvents(many, none, id, 5);
    expect(brief(r)).toEqual(['> p48', 'a48', '> p49', 'a49']);
    expect(r.earlier).toBe(true);
    const big = historyEvents([user('a'), bot('m', text('x'.repeat(5000))), user('b'), bot('m2', text('ok'))], none, id, 600, 1000);
    expect(brief(big)).toEqual(['> b', 'ok']);
    expect(historyEvents([], none, id)).toEqual({ events: [], earlier: false });
    expect(() => historyEvents([null, {}, { type: 'user' }, { type: 'assistant', message: { content: 'x' } }], none, id)).not.toThrow();
  });

  it('reads a prompt as I typed it', () => {
    expect(promptText('<system-reminder>be good</system-reminder>\nFix it')).toBe('Fix it');
    expect(promptText('<system-reminder>only</system-reminder>')).toBeNull();
    expect(promptText('<command-name>/model</command-name>')).toBeNull();
    expect(promptText('<bash-input>ls</bash-input>')).toBe('! ls');
    expect(promptText([{ type: 'tool_result', tool_use_id: 't' }])).toBeNull();
    expect(promptText('Why does <div> break?')).toBe('Why does <div> break?');
  });
});
