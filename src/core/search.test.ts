import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findInChat, findInDoc, queryWords, saidIn, snippet, Transcripts } from './search';

const line = (type: string, content: unknown, extra = {}) => JSON.stringify({ type, message: { content }, ...extra });

describe('search inside', () => {
  it('finds the line with all words, else the doc that has them all', () => {
    const md = '# Export\n\nThe rows stream.\nAs CSV, one per order.\n';
    expect(findInDoc(md, queryWords('csv ORDER'))).toEqual([{ line: 3, snippet: { before: 'As CSV, one per ', match: 'order', after: '.' } }]);
    expect(findInDoc(md, queryWords('stream order'))[0].line).toBe(2);
    expect(findInDoc(md, queryWords('stream xml'))).toEqual([]);
    expect(findInDoc(md, [])).toEqual([]);
  });
  it('cuts a long text around the match', () => {
    const s = snippet(`${'a '.repeat(200)}needle${' b'.repeat(200)}`, ['needle'], 10);
    expect([s.before.startsWith('…'), s.match, s.after.endsWith('…'), s.before.length < 15]).toEqual([true, 'needle', true, true]);
  });
  it('takes only what was said', () => {
    expect(saidIn(line('user', 'hi <system-reminder>secret\nstuff</system-reminder>there'))).toEqual({ who: 'me', text: 'hi there' });
    expect(saidIn(line('assistant', [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'Done.' }, { type: 'tool_use', input: {} }]))).toEqual({ who: 'claude', text: 'Done.' });
    for (const l of [line('user', [{ type: 'tool_result', content: 'out' }]), line('user', 'm', { isMeta: true }), line('assistant', [{ type: 'text', text: 's' }], { isSidechain: true }), '{', 'null', line('system', 'x')]) expect(saidIn(l)).toBeNull();
  });
  it('reads a transcript once, then only what was added; huge and unfinished lines don’t break it', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cockpit-search-'));
    mkdirSync(path.join(root, 'p'));
    const f = path.join(root, 'p', 's1.jsonl');
    writeFileSync(f, `${line('user', 'erste Frage üö')}\n${line('user', [{ type: 'tool_result', content: 'x'.repeat(3_000_000) }])}\n${line('assistant', [{ type: 'text', text: 'Antwort' }])}\n{"type":"us`);
    const t = new Transcripts(root);
    await t.locate();
    expect((await t.said('s1')).map((s) => s.text)).toEqual(['erste Frage üö', 'Antwort']);
    appendFileSync(f, `er","message":{"content":"zweite"}}\n`);
    expect((await t.said('s1')).map((s) => s.text)).toEqual(['erste Frage üö', 'Antwort', 'zweite']);
    expect(findInChat(await t.said('s1'), ['frage'])[0].who).toBe('me');
    expect(await t.said('nope')).toEqual([]);
  });
});
