/**
 * The work item at a glance, from `task.md` (+ `handoff.md`): which phases are done, where we
 * are now, what happened last, and the log grouped by phase instead of one long list.
 */
import { DONE } from './workflow';
import { parseTask, type TaskFront } from './task';

export type Outcome = 'passed' | 'skipped' | 'open' | 'moved' | null;

export interface OverviewEntry {
  /** "2026-11-28" or "2026-11-28 17:04"; empty when the entry has no date. */
  date: string;
  /** Phase id the entry is about, or a word like "intake"/"triage" that isn't a phase. */
  phase: string | null;
  outcome: Outcome;
  /** The entry without its date and phase. */
  text: string;
}

export type PhaseState = 'done' | 'current' | 'todo' | 'skipped';

export interface OverviewPhase {
  id: string;
  state: PhaseState;
  /** The phase's own doc in the work item folder (spec.md for "spec"), if it exists. */
  doc: string | null;
  entries: OverviewEntry[];
}

export interface Overview {
  front: TaskFront;
  phases: OverviewPhase[];
  /** Entries before or outside the phases (intake, triage, notes without a phase). */
  other: OverviewEntry[];
  latest: OverviewEntry | null;
  /** True when the latest entry says it waits for me. */
  waiting: boolean;
  allDone: boolean;
}

const DATE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?$/;

export function parseEntry(raw: string, phases: string[]): OverviewEntry {
  const parts = raw.split(' · ');
  let date = '';
  if (DATE.test(parts[0]?.trim() ?? '')) date = parts.shift()!.trim();
  let phase: string | null = null;
  const head = parts[0]?.trim() ?? '';
  const word = /^([A-Za-z][\w-]*)/.exec(head)?.[1] ?? null;
  if (word && (phases.includes(word) || head === word || /^\w[\w-]*\s*(\(|→)/.test(head))) {
    phase = word;
    const rest = head.slice(word.length).trim();
    parts[0] = rest;
    if (!parts[0]) parts.shift();
  }
  const text = parts.join(' · ').trim();
  return { date, phase, outcome: outcomeOf(text, raw), text };
}

function outcomeOf(text: string, raw: string): Outcome {
  const t = text.toLowerCase();
  if (/\bskipped\b/.test(t)) return 'skipped';
  if (/^(passed|done)\b|\bpassed\b|· done\b|^done/.test(t) || /\bdone\s*(→|·|$)/.test(t)) return 'passed';
  if (/\bmoved\b|^→/.test(t) || /→ .*\(moved\)/.test(raw)) return 'moved';
  if (/\bOPEN\b/.test(text) || /\b(waiting|paused)\b/i.test(text) || /^(next|started)\b/i.test(text)) return 'open';
  return null;
}

/** Doc that belongs to a phase: "spec" → spec.md, "slice" → slices.md. */
export function phaseDoc(phase: string, files: string[]): string | null {
  const lower = files.map((f) => f.toLowerCase());
  for (const name of [`${phase}.md`, `${phase}s.md`]) {
    const i = lower.indexOf(name.toLowerCase());
    if (i !== -1) return files[i];
  }
  return null;
}

export function buildOverview(taskMd: string, phases: string[], files: string[]): Overview {
  const { front, log } = parseTask(taskMd);
  const entries = log.map((l) => parseEntry(l.text.replace(/\n/g, ' '), phases));
  const cur = front.phase === DONE ? phases.length : phases.indexOf(front.phase);
  const out: OverviewPhase[] = phases.map((id, i) => {
    const mine = entries.filter((e) => e.phase === id);
    const last = mine[mine.length - 1];
    let state: PhaseState = cur === -1 ? 'todo' : i < cur ? 'done' : i === cur ? 'current' : 'todo';
    if (state === 'done' && last?.outcome === 'skipped') state = 'skipped';
    return { id, state, doc: phaseDoc(id, files), entries: mine };
  });
  const other = entries.filter((e) => !e.phase || !phases.includes(e.phase));
  const latest = entries[entries.length - 1] ?? null;
  return {
    front,
    phases: out,
    other,
    latest,
    waiting: !!latest && /\bwaiting\b|\bmy (ok|answer|pick|manual|check)/i.test(latest.text),
    allDone: front.phase === DONE,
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
