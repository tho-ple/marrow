import { describe, expect, it } from 'vitest';
import { activeItems, addItem, archive, archivedItems, buildDetail, canArchive, docTitle, emptyRegistry, guessItem, harmonize, refId, restore, sharing } from './items';
import type { StatusFile } from './status';

const status = (id: string, over: Partial<StatusFile> = {}): StatusFile => ({
  id,
  status: 'ready',
  cwd: 'C:\\repo',
  transcript: null,
  tab: null,
  ticket: 'K-1',
  phase: 'spec',
  firstPrompt: `step ${id}`,
  lastEvent: 'Stop',
  message: null,
  startedAt: '2026-11-28T10:00:00Z',
  updatedAt: '2026-11-28T10:05:00Z',
  endedAt: null,
  ...over,
});

describe('work item detail', () => {
  it('shows live steps with their status, closed ones as finished with name and date, and the log', () => {
    const live = [status('b', { status: 'working', startedAt: '2026-11-28T11:00:00Z' })];
    const closed = [status('a', { status: 'ended', endedAt: '2026-11-28T10:30:00Z' })];
    const task = '---\nkey: K-1\n---\n\n# Log\n\n- 2026-11-28 · intake\n- 2026-11-28 · spec · done\n  with a note\n';
    const d = buildDetail(live, closed, task, { b: 'my name' });
    expect(d.steps.map((s) => [s.session, s.name, s.live, s.status, s.endedAt])).toEqual([
      ['a', 'step a', false, 'ended', '2026-11-28T10:30:00Z'],
      ['b', 'my name', true, 'working', null],
    ]);
    expect(d.log.map((l) => l.text)).toEqual(['2026-11-28 · intake', '2026-11-28 · spec · done\nwith a note']);
  });
});

describe('archive', () => {
  it('is offered only after the last phase, takes items off the active list and restores them', () => {
    expect(canArchive('review')).toBe(false);
    expect(canArchive('done')).toBe(true);
    let reg = addItem(emptyRegistry(), { key: 'K-1', repo: 'C:\\repo', title: 'One' });
    reg = addItem(reg, { key: 'K-2', repo: 'C:\\repo', title: 'Two' });
    const id = refId({ key: 'K-1', repo: 'C:\\repo' });
    reg = archive(reg, id, '2026-11-28T12:00:00Z');
    expect(activeItems(reg).map((i) => i.key)).toEqual(['K-2']);
    expect(archivedItems(reg).map((i) => [i.key, i.title])).toEqual([['K-1', 'One']]);
    // survives a restart: the registry is plain JSON
    reg = JSON.parse(JSON.stringify(reg));
    reg = restore(reg, id);
    expect(activeItems(reg).map((i) => i.key).sort()).toEqual(['K-1', 'K-2']);
  });
});

describe('harmonize: every item in one shape', () => {
  const repo = 'C:\\Projekte\\shop';
  it('folds old phases, drops old keys, renames the old log heading and takes this machine’s repo path', () => {
    const md = '---\nkey: K-1\ntitle: Export orders\ntrack: feature\nphase: debrief\nrepo: D:\\elsewhere\\shop\nbranch: main\nstate: backlog\n---\n\n# Gate log\n\n- 2026-11-01 · intake\n';
    const h = harmonize({ key: 'K-1', repo, md, spec: null, ticket: null });
    expect(h.md).toBe(`---\nkey: K-1\ntitle: Export orders\nphase: work\nrepo: ${repo}\nbranch: main\n---\n\n# Log\n\n- 2026-11-01 · intake\n`);
    expect(h.changes).toEqual(['phase debrief → work', 'track, state dropped']);
  });

  it('leaves a harmonized item byte for byte alone', () => {
    const md = `---\nkey: K-1\ntitle: Export orders\nphase: spec\nrepo: ${repo}\n---\n\n# Log\n`;
    expect(harmonize({ key: 'K-1', repo, md, spec: '# Spec: Something else (K-1)', ticket: null })).toEqual({ md, changes: [] });
  });

  it('replaces a title that is just a pasted prompt with the one the spec gives itself', () => {
    const md = `---\nkey: K-5\ntitle: i have designed a brand kit "C:\\x.zip" rebrand t\nphase: work\nrepo: ${repo}\n---\n`;
    const h = harmonize({ key: 'K-5', repo, md, spec: '# Spec: Rebrand to Marrow (K-5)\n\nbody', ticket: null });
    expect(h.md).toContain('title: Rebrand to Marrow\n');
    expect(h.changes).toEqual(['title from the docs']);
  });

  it('gives a folder an agent made by hand (no task.md) a task.md', () => {
    const h = harmonize({ key: 'K-7', repo, md: '', spec: null, ticket: '# K-7: Status at a glance\n' });
    expect(h.md).toBe(`---\nkey: K-7\ntitle: Status at a glance\nphase: spec\nrepo: ${repo}\n---\n`);
    expect(h.changes).toEqual(['task.md added']);
  });

  it('reads the title docs give themselves', () => {
    expect(docTitle('# Spec: Agency over workflow (COCKPIT-4)\n', 'COCKPIT-4')).toBe('Agency over workflow');
    expect(docTitle('intro\n# COCKPIT-6: Commit fails\n', 'COCKPIT-6')).toBe('Commit fails');
    expect(docTitle('# COCKPIT-6\n', 'COCKPIT-6')).toBeNull();
    expect(docTitle(null, 'K')).toBeNull();
  });
});

describe('which item a session works on, when nobody said', () => {
  const items = [
    { id: 'a', key: 'K-1', repo: 'C:/R', folder: 'C:/R' },
    { id: 'b', key: 'K-2', repo: 'C:/R', folder: 'C:/R-k-2' },
    { id: 'c', key: 'K-12', repo: 'C:/R', folder: 'C:/R' },
  ];
  it('runs in an item’s own worktree', () => {
    expect(guessItem({ cwd: 'C:\\R-k-2\\src' }, items)).toBe('b');
    // Not a prefix match across folder names.
    expect(guessItem({ cwd: 'C:/R-k-20' }, items)).toBeNull();
  });
  it('names the key in its first prompt, in that item’s repo', () => {
    expect(guessItem({ cwd: 'C:/R', firstPrompt: '/spec K-1' }, items)).toBe('a');
    expect(guessItem({ cwd: 'C:/R/sub', firstPrompt: 'look at .work/K-12/spec.md' }, items)).toBe('c');
    expect(guessItem({ cwd: 'C:/Other', firstPrompt: '/spec K-1' }, items)).toBeNull();
    expect(guessItem({ cwd: 'C:/R', firstPrompt: 'K-1 and K-12' }, items)).toBeNull();
    expect(guessItem({ cwd: 'C:/R', firstPrompt: 'refactor the login' }, items)).toBeNull();
  });
  it('lists the open items sharing a folder (and so uncommitted changes)', () => {
    const open = items.map((i) => ({ ...i, open: i.id !== 'c' }));
    expect(sharing(open, 'a')).toEqual([]);
    expect(sharing(items.map((i) => ({ ...i, open: true })), 'a')).toEqual(['K-12']);
    expect(sharing(items.map((i) => ({ ...i, open: true })), 'b')).toEqual([]);
  });
});
