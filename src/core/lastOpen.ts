/**
 * LAST-1: the Claude sessions that were open when Marrow closed (or crashed), so they can be
 * resumed with one click. Nothing is ever started from this by itself.
 */
export interface LastSession {
  id: string;
  name: string;
  cwd: string;
  item: string | null;
  at: string;
}
export interface LastOpen {
  /** Open in Marrow now. */
  open: LastSession[];
  /** Open the last time, not resumed or dismissed yet. */
  last: LastSession[];
}

const isSession = (s: unknown): s is LastSession => {
  const x = s as LastSession;
  return !!x && typeof x.id === 'string' && typeof x.name === 'string' && typeof x.cwd === 'string' && typeof x.at === 'string';
};

/** What the file from the run before means for this one. */
export function startLastOpen(text: string | null, now: number): LastOpen {
  let v: Partial<LastOpen> = {};
  try {
    v = (JSON.parse(text ?? '{}') as Partial<LastOpen>) ?? {};
  } catch {
    /* half written: nothing to offer */
  }
  const list = [...(Array.isArray(v.open) ? v.open : []), ...(Array.isArray(v.last) ? v.last : [])].filter(isSession);
  const seen = new Set<string>();
  const last = list.filter((s) => now - Date.parse(s.at) < 14 * 86_400_000 && !seen.has(s.id) && seen.add(s.id));
  return { open: [], last: last.slice(0, 20) };
}

/** The sessions open now; what was resumed leaves the list. */
export function updateLastOpen(prev: LastOpen, open: LastSession[]): LastOpen {
  const ids = new Set(open.map((s) => s.id));
  return { open, last: prev.last.filter((s) => !ids.has(s.id)) };
}
