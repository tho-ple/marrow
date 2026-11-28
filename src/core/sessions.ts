import type { StatusFile } from './status';

export interface ProcInfo {
  pid: number;
  /** Process creation time, ms since epoch. */
  createdAt: number;
}

/**
 * Liveness for sessions started outside Cockpit (SES-4). The hook can't afford a process
 * lookup per event, so Cockpit assigns each external session the newest claude process that
 * already ran when the session started and isn't taken by another session.
 * Returns session id → pid, or null when no process fits (the session counts as closed).
 */
export function assignProcesses(
  sessions: Array<Pick<StatusFile, 'id' | 'startedAt'>>,
  procs: ProcInfo[],
  known: Map<string, number>,
  slackMs = 5000,
): Map<string, number | null> {
  const alive = new Set(procs.map((p) => p.pid));
  const result = new Map<string, number | null>();
  const taken = new Set<number>();
  for (const s of sessions) {
    const pid = known.get(s.id);
    if (pid !== undefined && alive.has(pid)) {
      result.set(s.id, pid);
      taken.add(pid);
    }
  }
  const open = sessions.filter((s) => !result.has(s.id)).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  for (const s of open) {
    const t = Date.parse(s.startedAt);
    const fit = procs
      .filter((p) => !taken.has(p.pid) && p.createdAt <= t + slackMs)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (fit) {
      result.set(s.id, fit.pid);
      taken.add(fit.pid);
    } else {
      result.set(s.id, null);
    }
  }
  return result;
}

/** The step's name (SES-6): my rename wins; else the first prompt's first line. */
export function stepName(s: Pick<StatusFile, 'id' | 'firstPrompt'>, renames: Record<string, string>): string {
  return renames[s.id] ?? s.firstPrompt ?? `session ${s.id.slice(0, 8)}`;
}

/** Resume command (TERM-3): `claude --resume <id>`, run in the session's own folder. */
export function resumeCommand(s: Pick<StatusFile, 'id' | 'cwd'>): { args: string[]; cwd: string } {
  return { args: ['--resume', s.id], cwd: s.cwd };
}
