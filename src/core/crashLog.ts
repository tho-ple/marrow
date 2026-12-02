import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Errors, in a file on this PC and nowhere else: <data>/errors.log, with one older one kept.
 * An entry is the message and the stack, never what was being worked on.
 */

const MAX_FILE = 512 * 1024;
const MAX_MESSAGE = 600;
const MAX_STACK = 4000;
/** The same error again within this time is counted, not written. */
const QUIET_MS = 60_000;
/** At most this many entries a minute, whatever they are. */
const PER_MINUTE = 30;
/** The same error shows one toast in this time. */
const TOAST_MS = 10 * 60_000;

export interface ErrorText {
  message: string;
  stack: string;
}

/** Message and stack of whatever was thrown; a thrown object's fields stay out of it. */
export function errorText(e: unknown): ErrorText {
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
  if (e && typeof e === 'object' && typeof (e as Error).message === 'string') {
    const err = e as Error;
    return { message: cut(err.message || err.name || 'Error', MAX_MESSAGE), stack: cut(String(err.stack ?? ''), MAX_STACK) };
  }
  return { message: typeof e === 'string' ? cut(e, MAX_MESSAGE) : e === undefined || e === null ? 'Unknown error' : `Thrown ${typeof e}`, stack: '' };
}

export function formatEntry(at: string, where: string, t: ErrorText, repeated = 0): string {
  // A stack starts with its message: written once.
  const i = t.stack.indexOf(t.message);
  const body = (i >= 0 ? t.stack.slice(i + t.message.length) : t.stack).replace(/^\s*\n/, '').trimEnd();
  return `${at} ${where}: ${t.message.trim()}${repeated ? ` (and ${repeated} more like it before)` : ''}\n${body ? `${body}\n` : ''}`;
}

/** Decides what a repeated error still does: written again, shown again, or only counted. */
export class ErrorGate {
  private seen = new Map<string, { logged: number; toasted: number; missed: number }>();
  private recent: number[] = [];

  take(where: string, t: ErrorText, now: number): { log: boolean; toast: boolean; repeated: number } {
    const key = `${where}|${t.message}|${t.stack.split('\n').find((l) => /^\s+at /.test(l)) ?? ''}`;
    if (this.seen.size > 500) this.seen.clear();
    const s = this.seen.get(key) ?? { logged: -Infinity, toasted: -Infinity, missed: 0 };
    this.seen.set(key, s);
    this.recent = this.recent.filter((x) => now - x < 60_000);
    if (now - s.logged < QUIET_MS || this.recent.length >= PER_MINUTE) {
      s.missed++;
      return { log: false, toast: false, repeated: 0 };
    }
    const repeated = s.missed;
    s.missed = 0;
    s.logged = now;
    this.recent.push(now);
    const toast = now - s.toasted >= TOAST_MS;
    if (toast) s.toasted = now;
    return { log: true, toast, repeated };
  }
}

/** Appends at once (the process may be about to go); a log that can't be written is no second error. */
export function writeEntry(file: string, entry: string, max = MAX_FILE): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      /* first entry */
    }
    if (size > 0 && size + Buffer.byteLength(entry) > max) renameSync(file, file.replace(/\.log$/, '.1.log'));
    appendFileSync(file, entry, 'utf8');
  } catch {
    /* nothing better to do */
  }
}
