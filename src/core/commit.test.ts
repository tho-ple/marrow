import { describe, expect, it } from 'vitest';
import { cleanDraft, commitPrompt, fileFingerprint, stillViewed } from './commit';
import type { DiffFile } from './diff';

const file = (path: string, text: string): DiffFile => ({
  path,
  oldPath: null,
  status: 'modified',
  binary: false,
  lines: [
    { kind: 'hunk', text: '@@ -1 +1 @@', oldNo: null, newNo: null },
    { kind: 'add', text, oldNo: null, newNo: 1 },
  ],
});

describe('proposed commit message', () => {
  it('asks for a short imperative subject, names the work item and the files, and cuts a huge diff', () => {
    const p = commitPrompt({ key: 'K-1', title: 'Export orders', stat: ' a.ts | 2 +-', diff: 'x'.repeat(30_000), files: ['a.ts', 'b.ts'] });
    expect(p).toContain('at most 72 characters');
    expect(p).toContain('Work item: K-1 Export orders');
    expect(p).toContain('- a.ts\n- b.ts');
    expect(p).toContain('(diff cut here)');
    expect(p.length).toBeLessThan(26_000);
  });

  it('takes the message out of fences, quotes and a preamble', () => {
    expect(cleanDraft('```\nAdd export\n\nWhy: CSV.\n```\n')).toBe('Add export\n\nWhy: CSV.');
    expect(cleanDraft("Here's the commit message:\nAdd export")).toBe('Add export');
    expect(cleanDraft('"Add export"')).toBe('Add export');
    expect(cleanDraft('  \n ')).toBeNull();
  });
});

describe('viewed files', () => {
  it('stay viewed while their diff is the same, and drop out when it changes or the file leaves the diff', () => {
    const a = file('a.ts', 'one');
    const b = file('b.ts', 'two');
    const ticked = { 'a.ts': fileFingerprint(a), 'b.ts': fileFingerprint(b) };
    expect(stillViewed(ticked, [a, b])).toEqual(ticked);
    expect(stillViewed(ticked, [file('a.ts', 'one, edited'), b])).toEqual({ 'b.ts': ticked['b.ts'] });
    expect(stillViewed(ticked, [b])).toEqual({ 'b.ts': ticked['b.ts'] });
  });
});
