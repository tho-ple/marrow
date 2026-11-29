import { entryState, type EntryState } from '../core/lanes';
import type { ItemView, SessionView } from '../core/store';
import { cardOf, itemOfTab, sessionOfTab, state } from './state';

/** A session as the explorer and the sessions tool window show it: Marrow's own terminal, or one running outside. */
export interface SessionEntry {
  /** The tab id, or "ext:<session id>" for a session outside Marrow. */
  key: string;
  tab: string | null;
  session: SessionView | null;
  kind: 'claude' | 'shell';
  name: string;
  cwd: string;
  status: 'needs-input' | 'working' | 'ready' | 'starting' | 'ended' | 'shell';
  item: string | null;
  updatedAt: string;
}

export function allSessions(): SessionEntry[] {
  const out: SessionEntry[] = [];
  for (const tab of state.order) {
    const t = state.tabs.get(tab);
    if (!t) continue;
    const s = sessionOfTab(tab)?.session ?? null;
    const status: SessionEntry['status'] = t.exited ? 'ended' : t.kind === 'shell' ? 'shell' : s && s.status !== 'ended' ? s.status : 'starting';
    out.push({ key: tab, tab, session: s, kind: t.kind, name: s?.name ?? t.info.title, cwd: t.info.cwd, status, item: itemOfTab(tab), updatedAt: s?.updatedAt ?? '' });
  }
  for (const c of state.board.cards) {
    if (c.session.tab || c.session.status === 'ended') continue;
    out.push({ key: `ext:${c.session.id}`, tab: null, session: c.session, kind: 'claude', name: c.session.name, cwd: c.session.cwd, status: c.session.status, item: c.item, updatedAt: c.session.updatedAt });
  }
  return out;
}

export const sessionsOf = (item: string | null) => allSessions().filter((s) => s.item === item);

const liveStatus = (s: SessionEntry) => (s.status === 'shell' || s.status === 'ended' ? 'ready' : s.status);

export function sessionState(s: SessionEntry): EntryState {
  return entryState([liveStatus(s)]);
}

export function itemState(item: ItemView): EntryState {
  return entryState(sessionsOf(item.id).map(liveStatus));
}

/** One short word for why something is in Input. */
export function whyWord(st: EntryState, item?: ItemView): string {
  if (st === 'asks') return 'asks';
  if (st === 'working') return '';
  if (item?.phase === 'done') return 'done';
  if (item && !item.hasTicket && item.phase === 'spec' && sessionsOf(item.id).length === 0) return 'no ticket';
  if (item && sessionsOf(item.id).length === 0) return '';
  return 'idle';
}

export interface Entry {
  kind: 'item' | 'loose';
  id: string;
  state: EntryState;
  updatedAt: string;
  live: boolean;
  item?: ItemView;
  session?: SessionEntry;
}

export function entries(): Entry[] {
  const items: Entry[] = state.board.items.map((i) => {
    const ss = sessionsOf(i.id);
    return { kind: 'item', id: i.id, state: itemState(i), updatedAt: [i.updatedAt, ...ss.map((s) => s.updatedAt)].sort().pop() ?? '', live: ss.some((s) => s.status !== 'ended'), item: i };
  });
  const loose: Entry[] = sessionsOf(null).map((s) => ({ kind: 'loose', id: s.key, state: sessionState(s), updatedAt: s.updatedAt, live: s.status !== 'ended', session: s }));
  return [...items, ...loose];
}

export function selectedItem(): ItemView | undefined {
  return state.sel?.kind === 'item' ? cardOf(state.sel.id) : undefined;
}
