import { describe, expect, it } from 'vitest';
import { startLastOpen, updateLastOpen, type LastSession } from './lastOpen';

const now = Date.parse('2026-12-01T12:00:00Z');
const s = (id: string, at = '2026-12-01T10:00:00Z'): LastSession => ({ id, name: id, cwd: 'c', item: null, at });

describe('sessions open last time', () => {
  it('offers what was open, and what was still on offer, once; old ones go', () => {
    const r = startLastOpen(JSON.stringify({ open: [s('a'), s('b')], last: [s('b'), s('c'), s('old', '2026-11-01T00:00:00Z'), { id: 1 }] }), now);
    expect(r.last.map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(r.open).toEqual([]);
  });
  it('a resumed session leaves the list', () => {
    expect(updateLastOpen({ open: [], last: [s('a'), s('b')] }, [s('a')])).toEqual({ open: [s('a')], last: [s('b')] });
  });
  it('a broken file offers nothing', () => {
    for (const t of [null, '', '{', 'null', '[]', '{"open":5}']) expect(startLastOpen(t, now)).toEqual({ open: [], last: [] });
  });
});
