/**
 * IDE-1: the explorer sorts specs and sessions by what they need from me, not by a process.
 * One lane, Input: a session asks something, or the work stopped and waits (to me those are
 * the same: it's my turn). Working and parked stay folded on one quiet line.
 */
import type { SessionStatus } from './status';

export type EntryState = 'asks' | 'working' | 'ready';

/** asks beats working beats ready; no live session is ready (it's my move). */
export function entryState(statuses: Array<SessionStatus | 'starting'>): EntryState {
  if (statuses.includes('needs-input')) return 'asks';
  if (statuses.some((s) => s === 'working' || s === 'starting')) return 'working';
  return 'ready';
}

export const inInput = (s: EntryState) => s !== 'working';

export interface Entry {
  id: string;
  state: EntryState;
  updatedAt: string;
}

/** Input order: questions first, then the most recently changed. */
export function inputOrder<T extends Entry>(entries: T[]): T[] {
  const rank = (e: T) => (e.state === 'asks' ? 0 : 1);
  return entries.filter((e) => inInput(e.state)).sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt));
}

/** Work in progress: everything that has a session asking or working. */
export function wipCount(entries: Array<{ state: EntryState; live: boolean }>): number {
  return entries.filter((e) => e.live && e.state !== 'ready').length;
}

// ---------- reminders (IDE-6) ----------

export type ReminderWhen = 'input' | 'idle10' | 'time';

export interface Reminder {
  when: ReminderWhen;
  /** For 'time': "15:00" (local). */
  at?: string;
  /** When I set it, ms. */
  setAt: number;
}

export interface Watch {
  state: EntryState;
  /** Since when it has been in Input without a break, ms; null while working. */
  inputSince: number | null;
}

/**
 * Whether a reminder fires now. 'input' fires on the move into Input (not when it already
 * waited as I set it), 'idle10' once it has waited 10 minutes, 'time' at the given time.
 */
export function shouldFire(r: Reminder, prev: Watch | undefined, now: Watch, nowMs: number, nowLocal: Date = new Date(nowMs)): boolean {
  switch (r.when) {
    case 'input':
      return inInput(now.state) && !!prev && !inInput(prev.state);
    case 'idle10':
      return now.inputSince !== null && nowMs - Math.max(now.inputSince, r.setAt) >= 10 * 60_000;
    case 'time': {
      const m = /^(\d{1,2}):(\d{2})$/.exec(r.at ?? '');
      if (!m) return false;
      const due = new Date(nowLocal);
      due.setHours(Number(m[1]), Number(m[2]), 0, 0);
      // Set for a time already past today: it means tomorrow.
      if (due.getTime() <= r.setAt) due.setDate(due.getDate() + 1);
      return nowLocal.getTime() >= due.getTime();
    }
  }
}

/** The next watch state, keeping how long it has waited across updates. */
export function nextWatch(prev: Watch | undefined, state: EntryState, nowMs: number): Watch {
  if (!inInput(state)) return { state, inputSince: null };
  return { state, inputSince: prev && prev.inputSince !== null ? prev.inputSince : nowMs };
}
