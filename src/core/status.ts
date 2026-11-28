/**
 * Session status as written by the hook (one file per session) and read by Cockpit.
 * This module must stay free of imports: the hook bundles it and may only use fs, path, os.
 */

export type SessionStatus = 'ready' | 'working' | 'needs-input' | 'ended';

export interface StatusFile {
  id: string;
  status: SessionStatus;
  cwd: string;
  transcript: string | null;
  /** Cockpit tab that started the session (COCKPIT_TAB). Absent: started outside Cockpit. */
  tab: string | null;
  /** Work item key and phase from COCKPIT_TICKET / COCKPIT_PHASE. */
  ticket: string | null;
  phase: string | null;
  /** First line of the first prompt: the step's name. */
  firstPrompt: string | null;
  lastEvent: string;
  message: string | null;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
}

export interface HookInput {
  session_id?: unknown;
  hook_event_name?: unknown;
  cwd?: unknown;
  transcript_path?: unknown;
  prompt?: unknown;
  message?: unknown;
}

export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Notification', 'Stop', 'SessionEnd'] as const;

const EVENT_STATUS: Record<(typeof HOOK_EVENTS)[number], SessionStatus> = {
  SessionStart: 'ready',
  UserPromptSubmit: 'working',
  Notification: 'needs-input',
  Stop: 'ready',
  SessionEnd: 'ended',
};

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

export function firstLine(text: string): string {
  return text.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0)?.slice(0, 120) ?? '';
}

/**
 * Next status file for a hook event. `prev` is the session's earlier file (live or closed), so a
 * resumed session keeps its name. Returns null for input that isn't a known event.
 */
export function applyHookEvent(
  prev: StatusFile | null,
  input: HookInput,
  env: Record<string, string | undefined>,
  now: string,
): StatusFile | null {
  const id = str(input.session_id);
  const event = str(input.hook_event_name);
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id) || !event || !(event in EVENT_STATUS)) return null;
  const status = EVENT_STATUS[event as keyof typeof EVENT_STATUS];

  const base: StatusFile = prev ?? {
    id,
    status,
    cwd: '',
    transcript: null,
    tab: null,
    ticket: null,
    phase: null,
    firstPrompt: null,
    lastEvent: event,
    message: null,
    startedAt: now,
    updatedAt: now,
    endedAt: null,
  };

  const next: StatusFile = { ...base, status, lastEvent: event, updatedAt: now };
  next.cwd = str(input.cwd) ?? base.cwd;
  next.transcript = str(input.transcript_path) ?? base.transcript;
  // The env belongs to the process that runs now: a session resumed outside Cockpit has no tab.
  if (event === 'SessionStart') {
    next.tab = str(env.COCKPIT_TAB);
    next.ticket = str(env.COCKPIT_TICKET) ?? base.ticket;
    next.phase = str(env.COCKPIT_PHASE) ?? base.phase;
    next.endedAt = null;
  } else {
    next.tab = base.tab ?? str(env.COCKPIT_TAB);
    next.ticket = base.ticket ?? str(env.COCKPIT_TICKET);
    next.phase = base.phase ?? str(env.COCKPIT_PHASE);
  }
  if (event === 'UserPromptSubmit' && !next.firstPrompt) {
    const p = str(input.prompt);
    if (p && firstLine(p)) next.firstPrompt = firstLine(p);
  }
  next.message = event === 'Notification' ? str(input.message) : null;
  if (event === 'SessionEnd') next.endedAt = now;
  return next;
}

/** Status colours, shared by the tab dots and the board (TERM-5). */
export const STATUS_COLOR: Record<SessionStatus | 'starting', string> = {
  'needs-input': '#e5534b',
  working: '#d29922',
  ready: '#3fb950',
  ended: '#8b949e',
  starting: '#8b949e',
};

export const STATUS_LABEL: Record<SessionStatus | 'starting', string> = {
  'needs-input': 'Needs input',
  working: 'Working',
  ready: 'Ready',
  ended: 'Ended',
  starting: 'Starting',
};
