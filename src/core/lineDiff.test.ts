import { describe, expect, it } from 'vitest';
import { lineDiff } from './lineDiff';

const show = (a: string, b: string, c?: number) => lineDiff(a, b, c).map((r) => ({ add: '+', del: '-', ctx: ' ', gap: '~' })[r.kind] + r.text);

describe('lineDiff', () => {
  it('shows changed lines with context and folds the rest', () => {
    expect(show('a\nb\nc\nd\ne\nf\n', 'a\nb\nc\nX\ne\nf\n', 1)).toEqual(['~2 unchanged lines', ' c', '-d', '+X', ' e', '~1 unchanged line']);
    expect(show('a\nb\nc', 'b\nc\nd')).toEqual(['-a', ' b', ' c', '+d']);
  });
  it('copes with new, emptied, equal, CRLF and huge files', () => {
    expect(show('', 'a\nb')).toEqual(['+a', '+b']);
    expect(show('a', '')).toEqual(['-a']);
    expect(show('a\r\nb', 'a\nb')).toEqual(['~2 unchanged lines']);
    const big = (x: string) => Array.from({ length: 3000 }, (_, i) => x + i).join('\n');
    expect(lineDiff(big('a'), big('b'))).toHaveLength(6000);
  });
});
