import type { BoardView, ItemView, SessionCard, SessionView } from '../core/store';
import type { TabInfo } from '../shared/api';

export interface TabState {
  info: TabInfo;
  /** For 'docs' tabs: a work item's docs without a session. */
  kind: 'claude' | 'shell' | 'docs';
  exited: boolean;
}

export const state = {
  board: { cards: [], items: [], needsMe: 0, workflowError: null, tracks: [] } as BoardView,
  tabs: new Map<string, TabState>(),
  order: [] as string[],
  /** 'board' or a tab id. */
  view: 'board' as string,
  /** Session ids, most recently focused first (ATT-2, WS-8). */
  focusOrder: [] as string[],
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
  const t = state.tabs.get(tab);
  if (t?.kind === 'docs') return t.info.item;
  const s = sessionOfTab(tab);
  if (s) return s.card.item;
  return t?.info.item ?? null;
}

export function noteFocus(sessionId: string): void {
  state.focusOrder = [sessionId, ...state.focusOrder.filter((x) => x !== sessionId)].slice(0, 200);
}
