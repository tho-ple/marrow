import { describe, expect, it } from 'vitest';
import { activeItems, addItem, archive, archivedItems, buildDetail, canArchive, emptyRegistry, itemStatus, refId, restore, slotHolders, slotOf } from './items';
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

describe('one active work item per repo and branch (WIP-1)', () => {
  const items = [
    { id: 'a', slot: slotOf('C:/R', 'main'), status: 'active' as const, phase: 'spec' },
    { id: 'b', slot: slotOf('c:/r', 'main'), status: 'backlog' as const, phase: 'spec' },
    { id: 'c', slot: slotOf('C:/R', 'feature'), status: 'active' as const, phase: 'spec' },
    { id: 'd', slot: slotOf('C:/R', 'main'), status: 'active' as const, phase: 'done' },
  ];
  it('counts only active, unfinished items on the same repo and branch', () => {
    expect(slotHolders(items, 'b', items[1].slot)).toEqual(['a']);
    expect(slotHolders(items, 'a', items[0].slot)).toEqual([]);
    expect(slotHolders(items, 'x', slotOf('C:/R', 'feature'))).toEqual(['c']);
  });
  it('reads backlog from task.md; older items without a state are active', () => {
    expect(itemStatus({ state: 'backlog' })).toBe('backlog');
    expect(itemStatus({})).toBe('active');
  });
});
