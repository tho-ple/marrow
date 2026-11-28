import { describe, expect, it } from 'vitest';
import { diffScope } from './diff';
import { autoOpen, changedBlocks, changedLines, docSize, isChangedSinceRead, isSpecDoc, isSpecPhase } from './docsPane';

describe('docs open by themselves', () => {
  const now = 1_000_000;
  it('shows a doc a step writes, unless I am reading in the pane right now', () => {
    expect(autoOpen('.work/K-1/spec.md', 'K-1', null, now)).toBe('show');
    expect(autoOpen('.work/K-1/spec.md', 'K-1', now - 29_000, now)).toBe('mark');
    expect(autoOpen('.work/K-1/spec.md', 'K-1', now - 31_000, now)).toBe('show');
  });
  it('only marks a doc of another work item, and ignores files outside the work item folders', () => {
    expect(autoOpen('.work/K-2/spec.md', 'K-1', null, now)).toBe('mark');
    expect(autoOpen('src/main.ts', 'K-1', null, now)).toBe('ignore');
    expect(autoOpen('README.md', 'K-1', null, now)).toBe('ignore');
  });
});

describe('changed since read', () => {
  it('marks a doc I never opened or that changed since, and not one I read as it is', () => {
    expect(isChangedSinceRead({}, 'a.md', 'x')).toBe(true);
    expect(isChangedSinceRead({ 'a.md': 'x' }, 'a.md', 'x')).toBe(false);
    expect(isChangedSinceRead({ 'a.md': 'x' }, 'a.md', 'y')).toBe(true);
  });

  it('highlights only the blocks that changed or were added', () => {
    const before = '# Title\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird.\n';
    const after = '# Title\n\nFirst paragraph.\n\nSecond paragraph, changed.\n\nThird.\n\nNew block.\n';
    const lines = changedLines(before, after);
    expect([...lines].sort((a, b) => a - b)).toEqual([4, 8]);
    // blocks as the renderer reports them: [startLine, endLine)
    const blocks: Array<[number, number]> = [
      [0, 1],
      [2, 3],
      [4, 5],
      [6, 7],
      [8, 9],
    ];
    expect(changedBlocks(blocks, lines)).toEqual([2, 4]);
  });
});

describe('what the pane shows', () => {
  it('shows only the spec while the spec phase runs', () => {
    expect(isSpecPhase('spec')).toBe(true);
    expect(isSpecPhase(' Spec ')).toBe(true);
    expect(isSpecPhase('build')).toBe(false);
    expect(isSpecPhase(null)).toBe(false);
    expect(isSpecDoc('.work/K-1/spec.md')).toBe(true);
    expect(isSpecDoc('.work/K-1/testplan.md')).toBe(false);
    expect(isSpecDoc('.work/K-1/myspec.md')).toBe(false);
  });
  it('says what the diff covers', () => {
    expect(diffScope('main', 0).title).toBe('Uncommitted changes');
    expect(diffScope('main', 0).detail).toContain("committed work isn't shown");
    expect(diffScope('main', 3)).toEqual({ title: 'Branch vs main', detail: '3 commits not on main, plus uncommitted changes' });
    expect(diffScope('main', 1).detail).toBe('1 commit not on main, plus uncommitted changes');
    expect(diffScope('main', 0, 'next')).toEqual({ title: 'Next commit', detail: "what isn't committed yet, against the last commit" });
    expect(diffScope('main', 2, 'next').detail).toContain('2 commits on the branch already');
  });
});

describe('doc size and budget', () => {
  it('counts lines and approximate tokens, ignoring trailing newlines and CRLF', () => {
    expect(docSize('.work/K-1/notes.md', 'abcd\r\nefgh\n\n')).toEqual({ lines: 2, tokens: 3, budget: null, over: false });
    expect(docSize('.work/K-1/notes.md', '')).toMatchObject({ lines: 0, tokens: 0 });
  });
  it('gives spec.md and testplan.md a token budget and warns only over it', () => {
    expect(docSize('.work/K-1/spec.md', 'x'.repeat(4 * 2500))).toMatchObject({ budget: 2500, over: false });
    expect(docSize('.work/K-1/spec.md', 'x'.repeat(4 * 2500 + 1))).toMatchObject({ budget: 2500, over: true });
    expect(docSize('.work/K-1/TestPlan.md', 'x'.repeat(4 * 2001))).toMatchObject({ budget: 2000, over: true });
    expect(docSize('.work/K-1/debrief.md', 'x'.repeat(40_000)).over).toBe(false);
  });
});
