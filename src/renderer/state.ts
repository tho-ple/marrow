import type { BoardView, ItemView, SessionCard, SessionView } from '../core/store';
import type { TabInfo } from '../shared/api';

export interface TabState {
  info: TabInfo;
  kind: 'claude' | 'shell';
  exited: boolean;
}

/** What the center shows: a spec (its artifacts and sessions), or one session without a spec. */
export type Selection = { kind: 'item'; id: string } | { kind: 'loose'; key: string } | null;

export const state = {
  board: { cards: [], items: [], parked: [], needsMe: 0 } as BoardView,
  /** Terminals Marrow runs, by tab id. */
  tabs: new Map<string, TabState>(),
  order: [] as string[],
  /** The terminal shown in the sessions tool window (or full size for a session without a spec). */
  view: null as string | null,
  sel: null as Selection,
  /** Per spec: the session tab I looked at last there. */
  lastTab: new Map<string, string>(),
  /** Session ids, most recently focused first (ATT-2, WS-8). */
  focusOrder: [] as string[],
  wipLimit: 3,
};

export function sessionOfTab(tab: string): { card: SessionCard; session: SessionView } | null {
  const card = state.board.cards.find((c) => c.session.tab === tab);
  return card ? { card, session: card.session } : null;
}

/** A work item as the board last showed it. */
export function cardOf(item: string): ItemView | undefined {
  return state.board.items.find((c) => c.id === item);
}

/** Work item a tab belongs to: from the board (attach can change it) or from how it was started. */
export function itemOfTab(tab: string): string | null {
  const s = sessionOfTab(tab);
  if (s) return s.card.item;
  return state.tabs.get(tab)?.info.item ?? null;
}

export function noteFocus(sessionId: string): void {
  state.focusOrder = [sessionId, ...state.focusOrder.filter((x) => x !== sessionId)].slice(0, 200);
}
