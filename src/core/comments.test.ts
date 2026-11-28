import { describe, expect, it } from 'vitest';
import { buildPrompt, deleteComment, editComment, sendTarget, type Comment } from './comments';

describe('comments sent to the session', () => {
  const list: Comment[] = [
    { id: '1', kind: 'doc', file: 'spec.md', heading: 'Terminal', quote: 'Closing a tab asks first.', text: 'Also for shell tabs?' },
    { id: '2', kind: 'diff', file: 'src/main.ts', line: 42, lineText: '  win.hide();', text: 'Why hide here?' },
  ];

  it('become one prompt: where, the quoted text, my comment, for each comment', () => {
    expect(buildPrompt(list)).toBe(
      'My 2 comments on the docs:\n\n' +
        'spec.md › Terminal\n> Closing a tab asks first.\nAlso for shell tabs?\n\n' +
        'src/main.ts:42\n>   win.hide();\nWhy hide here?',
    );
  });

  it('change the prompt when I edit or delete one', () => {
    const edited = editComment(list, '1', 'Shell tabs too.');
    expect(buildPrompt(edited)).toContain('Shell tabs too.');
    expect(buildPrompt(deleteComment(edited, '2'))).toBe('My comment on the docs:\n\nspec.md › Terminal\n> Closing a tab asks first.\nShell tabs too.');
  });

  it('go to the session I focused last, or start a step session when none is live', () => {
    const tabs = new Map([
      ['s1', 'tab1'],
      ['s2', 'tab2'],
    ]);
    expect(sendTarget(['s2', 's1'], tabs, 'C:\\repo')).toEqual({ kind: 'session', tab: 'tab2' });
    expect(sendTarget([], new Map(), 'C:\\repo')).toEqual({ kind: 'start', repo: 'C:\\repo' });
  });
});
