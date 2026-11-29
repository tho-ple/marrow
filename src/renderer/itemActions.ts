import type { ItemView, ParkedView } from '../core/store';
import type { TabInfo } from '../shared/api';
import { api, h } from './dom';
import { toast } from './ui';

/** What I do to a spec from the explorer, the glance or a dialog. */

const norm = (p: string) => p.toLowerCase().replace(/[\\/]+$/, '');

/** The item a new session in `folder` joins: its own worktree, or the repo's one open item (as main decides). */
export function itemInFolder(items: ItemView[], folder: string): ItemView | undefined {
  const open = items.filter((i) => i.phase !== 'done');
  const own = open.filter((i) => i.worktree && norm(i.worktree) === norm(folder));
  if (own.length === 1) return own[0];
  const here = open.filter((i) => !i.worktree && norm(i.repo) === norm(folder));
  return here.length === 1 ? here[0] : undefined;
}

export async function ownWorktree(item: Pick<ItemView, 'id' | 'key'>): Promise<void> {
  const r = await api.ownWorktree(item.id);
  if (r.ok) toast(`${item.key} now works in ${r.folder}. New sessions start there; running ones stay where they are.`);
  else toast(`No worktree for ${item.key}: ${r.error}`);
}

export async function phaseDone(card: Pick<ItemView, 'id' | 'key' | 'phase' | 'phases'>): Promise<void> {
  const from = card.phase;
  if (!(await api.phaseDone(card.id))) return;
  // The board push may not have arrived yet: the next step comes from the fixed flow.
  const input = h('input.note', { type: 'text', placeholder: 'Note (optional)' });
  const box = h('div', {}, h('div', { text: from === 'spec' ? `${card.key}: spec approved → work. Start a session when you want.` : `${card.key}: done.` }), input);
  const remove = toast(box, [{ label: 'Save note', run: () => api.logNote(card.id, input.value) }], 15000);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      void api.logNote(card.id, input.value);
      remove();
    }
  });
}

export async function archiveCard(item: ItemView): Promise<void> {
  if (await api.archive(item.id)) toast(`${item.key} archived. Open… brings it back.`);
}


/**
 * IDE-3: a parked spec back to work in one click: back in the explorer, and a session that
 * picks up where it stopped (from handoff.md when there is one).
 */
export async function resumeParked(p: Pick<ParkedView, 'id' | 'key'>): Promise<TabInfo | null> {
  await api.restore(p.id);
  const back = (await api.board()).items.find((i) => i.id === p.id);
  return resume(p, !!back?.hasHandoff);
}

export async function resume(p: Pick<ParkedView, 'id' | 'key'>, handoff: boolean): Promise<TabInfo | null> {
  if (handoff) return api.continueItem(p.id);
  return api.startStep(p.id, `Pick up ${p.key}: read .work/${p.key}/ (the log in task.md and the docs) and continue where it stopped. Ask me before you change direction.`);
}
