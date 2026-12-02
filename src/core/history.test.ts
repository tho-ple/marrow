import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { History, prunable, timeOf } from './history';
import { nodeFs } from './nodeFs';

const make = (now?: () => Date) => new History(nodeFs, mkdtempSync(path.join(tmpdir(), 'cockpit-hist-')), now);
const REL = '.work/K-1/spec.md';
const id = (ms: number) => new Date(ms).toISOString().replace(/[-:.]/g, '');

describe('artifact history', () => {
  it('keeps each new version once, newest first, also when two come in the same millisecond', async () => {
    const h = make(() => new Date('2026-12-01T10:00:00.000Z'));
    await Promise.all([h.record('r|K-1', REL, 'one'), h.record('r|K-1', REL, 'one'), h.record('r|K-1', REL, 'two'), h.record('r|K-1', REL, '  ')]);
    const v = await h.versions('r|K-1', REL);
    expect(v).toHaveLength(2);
    expect(await h.read('r|K-1', REL, v[0].id)).toBe('two');
    expect(await h.read('r|K-1', REL, v[1].id)).toBe('one');
    expect(v[1].at).toBe('2026-12-01T10:00:00.000Z');
  });

  it('keeps items and docs apart, and lists a doc that is gone from the repo', async () => {
    const h = make();
    await h.record('a|K-1', REL, 'a');
    await h.record('b|K-1', REL, 'b');
    await h.record('a|K-1', '.work/K-1/notes with space.md', 'n');
    expect(await h.docs('a|K-1')).toEqual(['.work/K-1/notes with space.md', REL]);
    expect(await h.versions('b|K-1', REL)).toHaveLength(1);
  });

  it('reads only its own versions', async () => {
    const h = make();
    expect(await h.read('a', REL, '../../../settings')).toBeNull();
    expect(timeOf('x')).toBeNull();
  });

  it('a burst of edits never pushes out an old version', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    const lastWeek = id(now - 9 * 24 * 3_600_000);
    const yesterday = id(now - 24 * 3_600_000);
    const burst = Array.from({ length: 200 }, (_, i) => id(now - 200_000 + i * 1000));
    const gone = prunable([lastWeek, yesterday, ...burst], now);
    expect(gone).not.toContain(lastWeek);
    expect(gone).not.toContain(yesterday);
    expect(gone).not.toContain(burst[199]);
    expect(gone).not.toContain(burst[160]);
    expect(gone.length).toBeGreaterThan(150);
  });
});
