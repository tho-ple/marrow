import { describe, expect, it } from 'vitest';
import { findMatches, type Piece } from './findText';

const run = (...parts: Array<string | [string]>): Piece[] => parts.map((p) => (Array.isArray(p) ? { text: p[0], breakBefore: true } : { text: p, breakBefore: false }));
const found = (pieces: Piece[], q: string) =>
  findMatches(pieces, q).matches.map((m) => {
    let out = '';
    for (let i = m.start[0]; i <= m.end[0]; i++) out += pieces[i].text.slice(i === m.start[0] ? m.start[1] : 0, i === m.end[0] ? m.end[1] : undefined);
    return out;
  });

describe('find in page', () => {
  it('ignores case and finds every place', () => expect(found(run('Export the export, EXPORT'), 'export')).toEqual(['Export', 'export', 'EXPORT']));

  it('matches across inline elements, not across blocks', () => {
    expect(found(run('to', 'CSV', ' file'), 'tocsv f')).toEqual(['toCSV f']);
    expect(found(run('to', ['CSV']), 'tocsv')).toEqual([]);
    expect(found(run('to', ['CSV']), 'to csv')).toEqual([]);
    expect(found(run('a', '', 'b'), 'ab')).toEqual(['ab']);
  });

  it('a space matches a line wrap', () => expect(found(run('the first\n  line'), 'first line')).toEqual(['first\n  line']));

  it('takes the query as text, not as a pattern', () => {
    expect(found(run('f(x) = [a-b] /c/'), 'f(x)')).toEqual(['f(x)']);
    expect(found(run('f(x) = [a-b] /c/'), '[a-b] /c/')).toEqual(['[a-b] /c/']);
    expect(found(run('abc'), '.')).toEqual([]);
    expect(found(run('a\\b|c^$'), '\\b|c^$')).toEqual(['\\b|c^$']);
  });

  it('keeps offsets right where lower-casing changes the length', () => expect(found(run('İİ Straße x'), 'straße')).toEqual(['Straße']));

  it('an empty query finds nothing; a flood is capped', () => {
    expect(found(run('a b'), ' ')).toEqual([]);
    expect(findMatches(run('a'.repeat(50)), 'a', 10)).toMatchObject({ more: true, matches: { length: 10 } });
    expect(findMatches(run('a'.repeat(10)), 'a', 10).more).toBe(false);
  });
});
