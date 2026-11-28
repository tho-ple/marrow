import type { SessionStatus, StatusFile } from './status';

export type Lane = 'needs-me' | 'working' | 'idle' | 'in-review';
export const LANES: Lane[] = ['needs-me', 'working', 'idle', 'in-review'];
export const LANE_TITLE: Record<Lane, string> = {
  'needs-me': 'Needs me',
  working: 'Working',
  idle: 'Idle',
  'in-review': 'In review',
};

/** ATT-1, first match wins. VIEW-3: In review = nothing working and a doc I have not read yet. */
export function deriveLane(statuses: SessionStatus[], unreadDoc: boolean): Lane {
  if (statuses.includes('needs-input')) return 'needs-me';
  if (statuses.includes('working')) return 'working';
  if (unreadDoc) return 'in-review';
  return 'idle';
}

export interface Placement {
  lane: Lane;
  /** The derived lane the last time we looked; a manual move sticks until this changes. */
  derived: Lane;
}

/** Auto-move only when the derived lane changes; a manual move sticks until then. */
export function place(prev: Placement | undefined, derived: Lane): Placement {
  if (!prev) return { lane: derived, derived };
  if (prev.derived !== derived) return { lane: derived, derived };
  return prev;
}

export function moveByHand(prev: Placement | undefined, lane: Lane, derived: Lane): Placement {
  return { lane, derived: prev?.derived ?? derived };
}

// ---------- links: which session belongs to which work item (SES-5) ----------

export interface Links {
  /** Session id → work item key, or null for "detached by me". */
  attach: Record<string, string | null>;
  /** Session id → my name for the step (SES-6). */
  names: Record<string, string>;
}

export const emptyLinks = (): Links => ({ attach: {}, names: {} });

export function workItemOf(s: Pick<StatusFile, 'id' | 'ticket'>, links: Links): string | null {
  if (Object.prototype.hasOwnProperty.call(links.attach, s.id)) return links.attach[s.id];
  return s.ticket ?? null;
}

export function attach(links: Links, sessionId: string, key: string): Links {
  return { ...links, attach: { ...links.attach, [sessionId]: key } };
}

export function detach(links: Links, sessionId: string): Links {
  return { ...links, attach: { ...links.attach, [sessionId]: null } };
}

export function rename(links: Links, sessionId: string, name: string): Links {
  const names = { ...links.names };
  if (name.trim()) names[sessionId] = name.trim();
  else delete names[sessionId];
  return { ...links, names };
}

// ---------- card click (ATT-2, SES-3) ----------

export type ClickTarget = { kind: 'tab'; tab: string; session: string } | { kind: 'resume'; session: string } | { kind: 'detail' };

/**
 * `live` are the card's live sessions; `focusOrder` lists session ids, most recently focused
 * first; `ownTabs` maps a session to its Cockpit tab when Cockpit runs it.
 */
export function clickTarget(live: Array<Pick<StatusFile, 'id' | 'updatedAt'>>, focusOrder: string[], ownTabs: Map<string, string>): ClickTarget {
  if (live.length === 0) return { kind: 'detail' };
  const rank = (id: string) => {
    const i = focusOrder.indexOf(id);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  // The session focused last; never focused: the one that changed last.
  const first = [...live].sort((a, b) => rank(a.id) - rank(b.id) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
  const tab = ownTabs.get(first.id);
  return tab ? { kind: 'tab', tab, session: first.id } : { kind: 'resume', session: first.id };
}
