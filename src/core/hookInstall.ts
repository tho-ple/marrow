import { HOOK_EVENTS } from './status';

/** Marker that identifies Cockpit's hook entries in `~/.claude/settings.json`. */
export const HOOK_MARK = 'cockpit-hook';

interface HookCommand {
  type: string;
  command: string;
  [k: string]: unknown;
}
interface HookGroup {
  matcher?: string;
  hooks: HookCommand[];
  [k: string]: unknown;
}
type Settings = Record<string, unknown> & { hooks?: Record<string, HookGroup[]> };

const isOurs = (h: unknown) => typeof (h as HookCommand)?.command === 'string' && (h as HookCommand).command.includes(HOOK_MARK);

export function hookCommand(nodePath: string, hookScript: string): string {
  // The script's file name contains the marker, so the entry is ours even if paths change.
  return `"${nodePath}" "${hookScript}"`;
}

/**
 * Adds Cockpit's hook to every event, keeping all other hooks and settings.
 * Installing twice gives the same result; a changed command replaces our old entry.
 */
export function mergeHooks(settings: Settings, command: string): Settings {
  const out: Settings = structuredClone(settings);
  const hooks: Record<string, HookGroup[]> = { ...(out.hooks ?? {}) };
  for (const event of HOOK_EVENTS) {
    const groups = (hooks[event] ?? [])
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) }))
      .filter((g) => g.hooks.length > 0);
    groups.push({ hooks: [{ type: 'command', command }] });
    hooks[event] = groups;
  }
  out.hooks = hooks;
  return out;
}

/** Takes Cockpit's hook out again; everything else stays as it was. */
export function removeHooks(settings: Settings): Settings {
  const out: Settings = structuredClone(settings);
  if (!out.hooks) return out;
  for (const [event, groups] of Object.entries(out.hooks)) {
    const kept = groups
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) }))
      .filter((g) => g.hooks.length > 0);
    if (kept.length > 0) out.hooks[event] = kept;
    else delete out.hooks[event];
  }
  return out;
}

export function isInstalled(settings: Settings, command: string): boolean {
  return HOOK_EVENTS.every((e) => (settings.hooks?.[e] ?? []).some((g) => (g.hooks ?? []).some((h) => h.command === command)));
}

// ---------- status line (plan limits) ----------

export const STATUS_FLAG = '--statusline';

export function statusLineCommand(nodePath: string, hookScript: string): string {
  return `${hookCommand(nodePath, hookScript)} ${STATUS_FLAG}`;
}

interface StatusLineSetting {
  type?: string;
  command?: string;
  [k: string]: unknown;
}

/** Whose status line is set: none, Cockpit's (this exact command or an older one), or someone else's. */
export function statusLineOwner(settings: Record<string, unknown>, command: string): 'none' | 'same' | 'ours' | 'other' {
  const s = settings.statusLine as StatusLineSetting | undefined;
  if (!s || typeof s !== 'object') return 'none';
  if (s.command === command) return 'same';
  return typeof s.command === 'string' && s.command.includes(HOOK_MARK) ? 'ours' : 'other';
}

/**
 * Sets Cockpit's status line, which records the plan limits Claude hands it.
 * A status line someone else set is never replaced: then limits stay unknown.
 */
export function mergeStatusLine(settings: Record<string, unknown>, command: string): Record<string, unknown> | null {
  const owner = statusLineOwner(settings, command);
  if (owner === 'other' || owner === 'same') return null;
  return { ...structuredClone(settings), statusLine: { type: 'command', command, padding: 0 } };
}

export function removeStatusLine(settings: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(settings);
  if (statusLineOwner(out, '') === 'ours') delete out.statusLine;
  return out;
}
