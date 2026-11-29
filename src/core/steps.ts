/**
 * The status of a work item at a glance (COCKPIT-7). Nothing here is a workflow: the strip is
 * read from what exists. The spec (approved or not), then every md file the agent chose to
 * write, oldest first, then my own steps (PR, review, …) and my checklist in verify.md.
 * Cockpit never runs a step on its own; a step is a button I press when I want.
 */
import { parse } from 'yaml';
import { normalizePhase, SPEC, DONE } from './flow';

/** One of my own steps, from steps.yaml. */
export interface StepDef {
  id: string;
  /** Button text; the id when not set. */
  label: string;
  /** What runs in a new Claude tab: a prompt or a /skill. `{KEY}` becomes the work item key. */
  run: string;
  /** The md file the step writes in the work item folder; when it exists the step shows as done. */
  doc: string | null;
}

export const STEPS_FILE = 'steps.yaml';

export const DEFAULT_STEPS_YAML = `# My own steps for a work item. Cockpit shows them after the agent's docs and never runs them
# on its own: each is a button on the overview. Edits apply without a restart.
# A repo may have its own list in <repo>/.work/steps.yaml.
#   run:  a prompt or a /skill for a new Claude tab; {KEY} is the work item key
#   doc:  the md file the step writes; when it exists the step shows as done
steps:
  - { id: validate, run: "/validate {KEY}", doc: validate.md }
  - { id: review,   run: "/review {KEY}",   doc: review.md }
  - { id: pr,       label: open PR, run: "/open-pr {KEY}", doc: pr.md }
`;

export type StepsResult = { ok: true; steps: StepDef[] } | { ok: false; error: string };

export function parseSteps(text: string): StepsResult {
  let data: unknown;
  try {
    data = parse(text);
  } catch (e) {
    return { ok: false, error: String((e as Error).message).split('\n')[0] };
  }
  const list = (data as { steps?: unknown } | null)?.steps;
  if (list === undefined || list === null) return { ok: true, steps: [] };
  if (!Array.isArray(list)) return { ok: false, error: '"steps:" must be a list' };
  const steps: StepDef[] = [];
  for (const raw of list) {
    const s = raw as Record<string, unknown> | null;
    if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !s.id.trim()) return { ok: false, error: 'every step needs an "id"' };
    if (typeof s.run !== 'string' || !s.run.trim()) return { ok: false, error: `step "${s.id}" needs "run"` };
    const id = s.id.trim();
    if (steps.some((x) => x.id === id)) return { ok: false, error: `step "${id}" appears twice` };
    steps.push({
      id,
      label: typeof s.label === 'string' && s.label.trim() ? s.label.trim() : id,
      run: s.run.trim(),
      doc: typeof s.doc === 'string' && s.doc.trim() ? s.doc.trim() : null,
    });
  }
  return { ok: true, steps };
}

export const stepCommand = (s: StepDef, key: string) => s.run.replace(/\{KEY\}/g, key);

// ---------- verify.md: my checklist ----------

export const CHECKS_FILE = 'verify.md';

export interface Check {
  text: string;
  done: boolean;
  /** 0-based line in verify.md. */
  line: number;
}

const CHECK = /^(\s*[-*]\s+\[)([ xX])(\]\s+)(.*)$/;

export function parseChecks(md: string): Check[] {
  const out: Check[] = [];
  md.replace(/\r\n/g, '\n')
    .split('\n')
    .forEach((l, line) => {
      const m = CHECK.exec(l);
      if (m && m[4].trim()) out.push({ text: m[4].trim(), done: m[2] !== ' ', line });
    });
  return out;
}

/** Adds an open check at the end; a missing file gets a heading first. */
export function addCheck(md: string | null, text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return md ?? '';
  const nl = md?.includes('\r\n') ? '\r\n' : '\n';
  const base = md && md.trim() ? md.replace(/\s*$/, '') + nl : `# Verify${nl}${nl}What I check before this is done. The agent may tick what it verified.${nl}${nl}`;
  return `${base}- [ ] ${t}${nl}`;
}

/** Ticks or unticks the check on `line`; anything else in the file stays as it is. */
export function toggleCheck(md: string, line: number, done: boolean): string {
  const nl = md.includes('\r\n') ? '\r\n' : '\n';
  const lines = md.split(/\r?\n/);
  const m = CHECK.exec(lines[line] ?? '');
  if (!m) return md;
  lines[line] = `${m[1]}${done ? 'x' : ' '}${m[3]}${m[4]}`;
  return lines.join(nl);
}

// ---------- the strip ----------

export type StripState = 'done' | 'now' | 'todo' | 'wait' | 'failed';

export interface StripStep {
  /** step, check, gate: a node of the workflow run (COCKPIT-8). */
  kind: 'spec' | 'doc' | 'own' | 'checks' | 'step' | 'check' | 'gate';
  id: string;
  label: string;
  state: StripState;
  /** The doc to open, when there is one. */
  rel: string | null;
  /** Changed since I last read it. */
  changed: boolean;
  /** A short word next to the label: "approved", "draft", "2/3". */
  note: string | null;
  /** Own steps not done yet: the command a click starts. */
  run: string | null;
}

export interface StripDoc {
  rel: string;
  changed: boolean;
}

/** Files that are not a step: the input, Cockpit's own, the hand-off, my checklist, a run's workflow. */
const NOT_A_STEP = /^(task|ticket|handoff|verify|workflow)\.md$/i;
const fileOf = (rel: string) => rel.split('/').pop() ?? rel;

export function buildStrip(o: {
  phase: string;
  key: string;
  /** The work item's md files, oldest first. */
  docs: StripDoc[];
  own: StepDef[];
  checks: Check[];
  /** A session of this item is working right now. */
  working: boolean;
}): StripStep[] {
  const phase = normalizePhase(o.phase);
  const out: StripStep[] = [];
  const spec = o.docs.find((d) => /^spec\.md$/i.test(fileOf(d.rel)));
  out.push({
    kind: 'spec',
    id: 'spec',
    label: 'spec',
    state: phase === SPEC ? (spec ? 'wait' : o.working ? 'now' : 'todo') : 'done',
    rel: spec?.rel ?? null,
    changed: spec?.changed ?? false,
    note: phase === SPEC ? (spec ? 'draft' : null) : spec ? 'approved' : 'skipped',
    run: null,
  });
  const ownDocs = new Set(o.own.map((s) => s.doc?.toLowerCase()).filter(Boolean));
  const agent = o.docs.filter((d) => {
    const f = fileOf(d.rel);
    return !/^spec\.md$/i.test(f) && !NOT_A_STEP.test(f) && !ownDocs.has(f.toLowerCase());
  });
  agent.forEach((d, i) => {
    const last = i === agent.length - 1;
    out.push({
      kind: 'doc',
      id: d.rel,
      label: fileOf(d.rel).replace(/\.md$/i, ''),
      // The newest doc is what the agent is on while it works.
      state: last && o.working && phase !== SPEC && phase !== DONE ? 'now' : 'done',
      rel: d.rel,
      changed: d.changed,
      note: null,
      run: null,
    });
  });
  if (o.checks.length) {
    const n = o.checks.filter((c) => c.done).length;
    const rel = o.docs.find((d) => fileOf(d.rel).toLowerCase() === CHECKS_FILE)?.rel ?? null;
    out.push({ kind: 'checks', id: 'checks', label: 'checks', state: n === o.checks.length ? 'done' : 'todo', rel, changed: false, note: `${n}/${o.checks.length}`, run: null });
  }
  for (const s of o.own) {
    const doc = s.doc ? o.docs.find((d) => fileOf(d.rel).toLowerCase() === s.doc!.toLowerCase()) : undefined;
    out.push({ kind: 'own', id: s.id, label: s.label, state: doc ? 'done' : 'todo', rel: doc?.rel ?? null, changed: doc?.changed ?? false, note: null, run: doc ? null : stepCommand(s, o.key) });
  }
  return out;
}

// ---------- the headline ----------

export type Tone = 'you' | 'busy' | 'idle' | 'done' | 'todo';

export interface Headline {
  tone: Tone;
  text: string;
  /** What the main button does. */
  action: 'start-spec' | 'add-ticket' | 'approve-spec' | 'go-to-session' | 'start-session' | 'archive' | 'continue-workflow' | null;
}

/**
 * One line that says what is going on: whose turn it is. `sessions` are the item's live
 * sessions; `unread` is true when a doc changed since I last read it.
 */
export function headline(o: { phase: string; hasSpec: boolean; hasTicket?: boolean; sessions: Array<{ status: string }>; unread: boolean; logWaits: boolean }): Headline {
  const phase = normalizePhase(o.phase);
  const live = o.sessions.filter((s) => s.status !== 'ended');
  if (phase === DONE) return { tone: 'done', text: 'Done', action: 'archive' };
  if (live.some((s) => s.status === 'needs-input')) return { tone: 'you', text: 'A session waits for your input', action: 'go-to-session' };
  if (live.some((s) => s.status === 'working')) return { tone: 'busy', text: phase === SPEC ? 'Agent is writing the spec' : 'Agent is working', action: 'go-to-session' };
  if (phase === SPEC) {
    if (o.hasSpec) return { tone: 'you', text: 'Spec waits for your approval', action: 'approve-spec' };
    // TICK-1: /spec needs ticket text; without it the one thing to do is to write the ticket.
    if (o.hasTicket === false) return { tone: 'todo', text: 'No ticket yet', action: 'add-ticket' };
    return { tone: 'todo', text: 'No spec yet', action: live.length ? 'go-to-session' : 'start-spec' };
  }
  if (o.unread) return { tone: 'you', text: 'New docs to review', action: live.length ? 'go-to-session' : 'start-session' };
  if (o.logWaits) return { tone: 'you', text: 'Waits for you', action: live.length ? 'go-to-session' : 'start-session' };
  if (live.length) return { tone: 'idle', text: 'Agent is idle: your turn', action: 'go-to-session' };
  return { tone: 'idle', text: 'No session running', action: 'start-session' };
}
