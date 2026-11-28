import { describe, expect, it } from 'vitest';
import { autoOpen, changedBlocks, changedLines, isChangedSinceRead } from './docsPane';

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
