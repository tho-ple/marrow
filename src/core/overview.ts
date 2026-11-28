/**
 * The work item at a glance, from `task.md` (+ `handoff.md`): which step it is in, what happened
 * last, and the log as one timeline (VIEW-2). The md files the agent wrote are its "phases".
 */
import { DONE, normalizePhase } from './flow';
import { parseTask, type TaskFront } from './task';

export interface OverviewEntry {
  /** "2026-11-28" or "2026-11-28 17:04"; empty when the entry has no date. */
  date: string;
  /** The leading word of the entry ("spec", "intake", "build"…), when it has one. */
  topic: string | null;
  /** The entry without its date and topic. */
  text: string;
}

export interface Overview {
  front: TaskFront;
  /** The log, oldest first. */
  log: OverviewEntry[];
  latest: OverviewEntry | null;
  /** True when the latest entry says it waits for me. */
  waiting: boolean;
  allDone: boolean;
}

const DATE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?$/;

export function parseEntry(raw: string): OverviewEntry {
  const parts = raw.split(' · ');
  let date = '';
  if (DATE.test(parts[0]?.trim() ?? '')) date = parts.shift()!.trim();
  let topic: string | null = null;
  const head = parts[0]?.trim() ?? '';
  if (parts.length > 1 && /^[A-Za-z][\w-]*$/.test(head)) {
    topic = head;
    parts.shift();
  }
  return { date, topic, text: parts.join(' · ').trim() };
}

export function buildOverview(taskMd: string): Overview {
  const { front, log } = parseTask(taskMd);
  const entries = log.map((l) => parseEntry(l.text.replace(/\n/g, ' ')));
  const latest = entries[entries.length - 1] ?? null;
  const phase = normalizePhase(front.phase);
  return {
    front: { ...front, phase },
    log: entries,
    latest,
    waiting: !!latest && /\bwaiting\b|\bmy (ok|answer|pick|manual|check)/i.test(latest.text),
    allDone: phase === DONE,
  };
}

/** The markdown under a "## <title>" heading (up to the next heading of the same level or higher). */
export function section(md: string, title: RegExp): string | null {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((l) => /^##\s+/.test(l) && title.test(l.replace(/^##\s+/, '').trim()));
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && !/^#{1,2}\s+/.test(lines[end])) end++;
  const body = lines.slice(start + 1, end).join('\n').trim();
  return body || null;
}

/** VIEW-1: the agent's md files, oldest first (creation time, then name); task.md feeds the log, not the list. */
export function orderDocs<T extends { name: string; created: number }>(docs: T[]): T[] {
  return docs
    .filter((d) => d.name.toLowerCase() !== 'task.md')
    .sort((a, b) => a.created - b.created || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}
