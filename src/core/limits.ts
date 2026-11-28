/**
 * Plan limits (5-hour and weekly quota) as Claude Code hands them to its status line command.
 * The hook bundles this module, so it must stay free of imports.
 */

export interface LimitWindow {
  /** 0–100. */
  pct: number;
  /** ISO time the window resets, if known. */
  resetsAt: string | null;
}

export interface RateLimits {
  fiveHour: LimitWindow | null;
  week: LimitWindow | null;
  /** When Claude last reported them. */
  at: string;
}

/** Claude sends seconds since epoch; accept ms and ISO strings too. */
export function toIso(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === 'string' && !Number.isNaN(Date.parse(v))) return new Date(v).toISOString();
  return null;
}

function window(v: unknown): LimitWindow | null {
  const w = v as { used_percentage?: unknown; resets_at?: unknown } | null;
  if (!w || typeof w !== 'object' || typeof w.used_percentage !== 'number' || !Number.isFinite(w.used_percentage)) return null;
  return { pct: Math.min(Math.max(w.used_percentage, 0), 100), resetsAt: toIso(w.resets_at) };
}

/** Limits from the status line's input JSON; null when it carries none (API key, Bedrock, …). */
export function limitsFromStatusInput(input: unknown, now: string): RateLimits | null {
  const rl = (input as { rate_limits?: { five_hour?: unknown; seven_day?: unknown } } | null)?.rate_limits;
  if (!rl || typeof rl !== 'object') return null;
  const fiveHour = window(rl.five_hour);
  const week = window(rl.seven_day);
  if (!fiveHour && !week) return null;
  return { fiveHour, week, at: now };
}

/** A window whose reset time has passed is back at 0 %, whatever was last reported. */
export function current(w: LimitWindow | null, nowMs: number): LimitWindow | null {
  if (!w) return null;
  if (w.resetsAt && Date.parse(w.resetsAt) <= nowMs) return { pct: 0, resetsAt: null };
  return w;
}

/**
 * How far into the window we are (0–1), from its reset time and length.
 * Lets the UI say whether usage runs ahead of an even pace.
 */
export function elapsed(w: LimitWindow | null, lengthMs: number, nowMs: number): number | null {
  if (!w?.resetsAt) return null;
  const left = Date.parse(w.resetsAt) - nowMs;
  return Math.min(Math.max(1 - left / lengthMs, 0), 1);
}

export const FIVE_HOURS = 5 * 3600_000;
export const WEEK = 7 * 24 * 3600_000;

/** What Cockpit's status line prints in the terminal. */
export function statusLineText(r: RateLimits | null): string {
  if (!r) return '';
  const part = (label: string, w: LimitWindow | null) => (w ? `${label} ${Math.round(w.pct)}%` : null);
  return [part('5h', r.fiveHour), part('wk', r.week)].filter(Boolean).join(' · ');
}
