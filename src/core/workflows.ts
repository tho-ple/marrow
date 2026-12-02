/**
 * Workflows: how I describe to an agent what has to be done for a kind of task (a dependency
 * update, a small bug) and which verifications I want to see, and when. Nothing here runs a
 * state machine: a workflow compiles into a prompt and the agent works freely inside it. What
 * Cockpit owns is the proof: it re-runs every check that has a command, so a green check is a
 * real exit code, not the agent saying so.
 *
 * The file is the source of truth and the editor is one view of it:
 *   <data>/workflows/<id>.md          mine, for every repo
 *   <repo>/.work/workflows/<id>.md    the repo's, wins on the same id
 * Frontmatter holds the nodes, the body holds free notes for the agent.
 *
 * At run time, in .work/<KEY>/:
 *   workflow.md    the snapshot the agent follows (what was asked)
 *   run.md         the agent's log: one `- [x] <id> · <line>` per node it finished
 *   evidence/      what the agent shows for a check (output, a screenshot, …)
 *   verified.json  Cockpit's own re-run of the check commands
 */
import { parse, stringify } from 'yaml';

export type NodeKind = 'step' | 'check' | 'gate';
/** What a check shows me besides pass/fail. */
export type Evidence = 'none' | 'output' | 'screenshot' | 'diff' | 'note';
/** When a check shows up in my report. */
export type Show = 'always' | 'on-fail' | 'never';
/** When a gate stops the agent for me. */
export type Stop = 'always' | 'on-fail';

export const EVIDENCE: Evidence[] = ['none', 'output', 'screenshot', 'diff', 'note'];
export const SHOW: Show[] = ['always', 'on-fail', 'never'];
export const STOP: Stop[] = ['always', 'on-fail'];

export interface WfNode {
  id: string;
  kind: NodeKind;
  /** step: the instruction. check: what must be true. gate: a name for the stop. */
  text: string;
  /** check: a command whose exit code is the truth. Cockpit re-runs it. */
  run: string | null;
  evidence: Evidence;
  show: Show;
  /** check: when it fails, go back to this earlier step and try again… */
  loop: string | null;
  /** …at most this many times. */
  max: number;
  stop: Stop;
}

export interface Workflow {
  name: string;
  /** One line on what it is for (the picker shows it). */
  about: string;
  nodes: WfNode[];
  /** Free notes for the agent: everything the graph doesn't say. */
  notes: string;
}

export const WORKFLOWS_DIR = 'workflows';
export const SNAPSHOT_FILE = 'workflow.md';
export const RUN_FILE = 'run.md';
export const VERIFIED_FILE = 'verified.json';

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'node';

export function newNode(kind: NodeKind, taken: string[], text = ''): WfNode {
  const base = kind === 'gate' ? 'gate' : kind === 'check' ? 'check' : 'step';
  let n = 1;
  while (taken.includes(`${base}-${n}`)) n++;
  return { id: `${base}-${n}`, kind, text, run: null, evidence: kind === 'check' ? 'output' : 'none', show: 'always', loop: null, max: 3, stop: 'on-fail' };
}

// ---------- the file ----------

export type ParseResult = { ok: true; wf: Workflow } | { ok: false; error: string };

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const oneOf = <T extends string>(v: unknown, all: T[], dflt: T): T => (all.includes(v as T) ? (v as T) : dflt);

export function parseWorkflow(text: string, fallbackName = 'workflow'): ParseResult {
  const m = FRONT.exec(text.replace(/^﻿/, ''));
  if (!m) return { ok: false, error: 'no frontmatter: the file starts with --- and the nodes' };
  let data: Record<string, unknown>;
  try {
    data = (parse(m[1]) ?? {}) as Record<string, unknown>;
  } catch (e) {
    return { ok: false, error: String((e as Error).message).split('\n')[0] };
  }
  const list = data.nodes ?? [];
  if (!Array.isArray(list)) return { ok: false, error: '"nodes:" must be a list' };
  const nodes: WfNode[] = [];
  for (const [i, raw] of list.entries()) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const kind: NodeKind | null = 'step' in r ? 'step' : 'check' in r ? 'check' : 'gate' in r ? 'gate' : null;
    if (!kind) return { ok: false, error: `node ${i + 1} needs "step:", "check:" or "gate:"` };
    const textOf = str(r[kind]);
    const n = newNode(kind, nodes.map((x) => x.id), textOf);
    const id = str(r.id) || (textOf ? slug(textOf) : n.id);
    if (nodes.some((x) => x.id === id)) return { ok: false, error: `id "${id}" appears twice` };
    nodes.push({
      ...n,
      id,
      run: str(r.run) || null,
      evidence: oneOf(r.evidence, EVIDENCE, n.evidence),
      show: oneOf(r.show, SHOW, 'always'),
      loop: str(r.loop) || null,
      max: Math.max(1, Math.min(9, Number(r.max) || 3)),
      stop: oneOf(r.stop, STOP, 'on-fail'),
    });
  }
  const wf: Workflow = { name: str(data.name) || fallbackName, about: str(data.about), nodes, notes: m[2].trim() };
  const problem = validate(wf)[0];
  return problem ? { ok: false, error: problem } : { ok: true, wf };
}

/** What would make the agent stumble; the editor shows these before saving. */
export function validate(wf: Workflow): string[] {
  const out: string[] = [];
  if (!wf.nodes.length) out.push('a workflow needs at least one node');
  wf.nodes.forEach((n, i) => {
    if (!n.text.trim()) out.push(`${n.kind} ${i + 1} has no text`);
    if (n.loop) {
      const t = wf.nodes.findIndex((x) => x.id === n.loop);
      if (t < 0) out.push(`"${n.text || n.id}" loops back to "${n.loop}", which doesn't exist`);
      else if (t >= i) out.push(`"${n.text || n.id}" can only loop back to an earlier step`);
      else if (wf.nodes[t].kind !== 'step') out.push(`"${n.text || n.id}" must loop back to a step`);
    }
  });
  return out;
}

/** Back to the file: only what differs from the defaults, so a hand-written file stays short. */
export function serializeWorkflow(wf: Workflow): string {
  const nodes = wf.nodes.map((n) => {
    const o: Record<string, unknown> = { [n.kind]: n.text.trim(), id: n.id };
    if (n.kind === 'check') {
      if (n.run) o.run = n.run;
      if (n.evidence !== 'output') o.evidence = n.evidence;
      if (n.show !== 'always') o.show = n.show;
      if (n.loop) {
        o.loop = n.loop;
        o.max = n.max;
      }
    }
    if (n.kind === 'gate') o.stop = n.stop;
    return o;
  });
  const front: Record<string, unknown> = { name: wf.name.trim() || 'workflow' };
  if (wf.about.trim()) front.about = wf.about.trim();
  front.nodes = nodes;
  const yaml = stringify(front, { lineWidth: 0 }).trimEnd();
  return `---\n${yaml}\n---\n\n${wf.notes.trim() ? wf.notes.trim() + '\n' : ''}`;
}

/** A workflow with no gate that always stops runs from the prompt to the PR without me. */
export function autonomy(wf: Workflow): { automated: boolean; stops: number; label: string } {
  const always = wf.nodes.filter((n) => n.kind === 'gate' && n.stop === 'always').length;
  const onFail = wf.nodes.filter((n) => n.kind === 'gate' && n.stop === 'on-fail').length;
  if (always) return { automated: false, stops: always, label: `stops for you ${always}×` };
  return { automated: true, stops: 0, label: onFail ? 'automated · stops only on a failed check' : 'automated' };
}

// ---------- the prompt ----------

const EVIDENCE_TEXT: Record<Evidence, string> = {
  none: '',
  output: 'save the command output (the end of it is enough)',
  screenshot: 'take a screenshot of the change in the running app',
  diff: 'save the relevant diff',
  note: 'write two or three lines on how you checked it',
};

/** What the agent gets: short, numbered, with the contract for run.md and the gates. */
export function workflowPrompt(wf: Workflow, key: string): string {
  const dir = `.work/${key}`;
  const lines: string[] = [];
  lines.push(`Run the workflow "${wf.name}" for ${key}. It is in ${dir}/${SNAPSHOT_FILE}; the ticket is ${dir}/ticket.md.`);
  lines.push('Work freely inside each step. Do the nodes in order:');
  wf.nodes.forEach((n, i) => {
    const no = `${i + 1}. [${n.id}]`;
    if (n.kind === 'step') lines.push(`${no} ${n.text.replace(/\{KEY\}/g, key)}`);
    else if (n.kind === 'check') {
      const how = n.run ? ` Run \`${n.run}\`: exit code 0 is a pass.` : '';
      const ev = EVIDENCE_TEXT[n.evidence] ? ` Evidence: ${EVIDENCE_TEXT[n.evidence]} in ${dir}/evidence/${n.id}.*` : '';
      const loop = n.loop ? ` If it fails, go back to [${n.loop}] and try again, at most ${n.max} times.` : '';
      lines.push(`${no} Check: ${n.text}.${how}${ev}${loop}`);
    } else {
      lines.push(
        n.stop === 'always'
          ? `${no} Gate "${n.text}": stop here and wait for my ok before you go on.`
          : `${no} Gate "${n.text}": if a check before it failed and you could not fix it, stop here and wait for me. Otherwise go on.`,
      );
    }
  });
  lines.push(
    `After each node add a line to ${dir}/${RUN_FILE}: "- [x] <id> · what happened" when done or passed, "- [!] <id> · why" when it failed, "- [?] <id> · what you need" when you stop at a gate.`,
    `Cockpit re-runs the check commands itself when you're done, so don't mark a check as passed that you didn't see pass.`,
  );
  return lines.join('\n');
}

const HOW = '## How to run';

/** The snapshot in .work/<KEY>/workflow.md: the workflow as I wrote it, plus the compiled instructions. */
export function snapshotText(wf: Workflow, key: string): string {
  return `${serializeWorkflow(wf).trimEnd()}

${HOW}

Written by Cockpit from the nodes above. For this item it replaces "spec first": the workflow says what has to happen.

${workflowPrompt(wf, key)}
`;
}

/** Reads a snapshot back: the compiled section is not part of the notes. */
export function parseSnapshot(text: string): ParseResult {
  const at = text.indexOf(`
${HOW}
`);
  return parseWorkflow(at >= 0 ? text.slice(0, at + 1) : text);
}

/** The one line the agent gets; the rest is in the snapshot. */
export const runPrompt = (wf: Workflow, key: string) => `Run the workflow "${wf.name}" for ${key}: follow "${HOW.slice(3)}" in .work/${key}/${SNAPSHOT_FILE}.`;

// ---------- run.md: the agent's log ----------

export type Mark = 'done' | 'failed' | 'waiting';
export interface RunEntry {
  mark: Mark;
  text: string;
}

const RUN_LINE = /^\s*[-*]\s+\[([ xX!?])\]\s+([A-Za-z0-9_.-]+)\s*(?:[·:—-]\s*(.*))?$/;

/** The last line for each node wins: a check that failed and then passed counts as passed. */
export function parseRun(md: string | null): Map<string, RunEntry> {
  const out = new Map<string, RunEntry>();
  for (const l of (md ?? '').split(/\r?\n/)) {
    const m = RUN_LINE.exec(l);
    if (!m || m[1] === ' ') continue;
    out.set(m[2], { mark: m[1] === '!' ? 'failed' : m[1] === '?' ? 'waiting' : 'done', text: (m[3] ?? '').trim() });
  }
  return out;
}

// ---------- verified.json: Cockpit's own re-run ----------

export interface Verified {
  id: string;
  ok: boolean;
  code: number | null;
  /** The end of stdout+stderr. */
  tail: string;
  ms: number;
}
export interface VerifiedFile {
  at: string;
  results: Verified[];
}

export function parseVerified(text: string | null): VerifiedFile | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as VerifiedFile;
    return Array.isArray(v?.results) ? v : null;
  } catch {
    return null;
  }
}

export const tail = (s: string, lines = 30) => s.replace(/\r\n/g, '\n').trimEnd().split('\n').slice(-lines).join('\n');

// ---------- the report: what I see instead of code and logs ----------

export type RowState = 'pass' | 'fail' | 'pending' | 'claimed';

export interface ReportRow {
  id: string;
  text: string;
  state: RowState;
  /** Who says so: Cockpit ran the command, or only the agent's run.md. */
  source: 'cockpit' | 'agent' | null;
  /** The agent's line from run.md. */
  note: string | null;
  /** Cockpit's re-run disagrees with what the agent wrote. */
  disagrees: boolean;
  /** Cockpit's output tail, when it ran the command. */
  output: string | null;
  /** The evidence file the agent left, relative to the repo. */
  evidence: string | null;
  evidenceKind: Evidence;
  run: string | null;
}

export interface WorkflowStatus {
  name: string;
  autonomy: string;
  /** The nodes in order with their state, for the strip. */
  nodes: Array<{ id: string; kind: NodeKind; label: string; state: 'done' | 'now' | 'todo' | 'wait' | 'fail' }>;
  /** The checks my preferences want me to see. */
  rows: ReportRow[];
  /** Checks my preferences keep out of sight (passing on-fail ones, never ones). */
  hidden: number;
  passed: number;
  total: number;
  /** Every node has a mark in run.md. */
  complete: boolean;
  /** A check with a command that Cockpit hasn't re-run since run.md last changed. */
  needsVerify: boolean;
  verifiedAt: string | null;
  /** The gate the agent waits at, if any. */
  waitingAt: string | null;
}

/** A chip label: the first sentence, cut to fit. */
const short = (s: string, n = 28) => {
  const first = s.split(/(?<=[.!?])\s/)[0].replace(/[.!?]$/, '').trim();
  return first.length > n ? first.slice(0, n - 1).trimEnd() + '…' : first;
};

export function workflowStatus(o: {
  wf: Workflow;
  run: Map<string, RunEntry>;
  verified: VerifiedFile | null;
  /** When run.md last changed (ISO), to know whether the re-run is stale. */
  runChangedAt: string | null;
  /** Evidence files in .work/<KEY>/evidence, repo-relative. */
  evidence: string[];
  working: boolean;
}): WorkflowStatus {
  const { wf, run } = o;
  const byId = new Map((o.verified?.results ?? []).map((r) => [r.id, r]));
  const rows: ReportRow[] = [];
  let hidden = 0;
  let passed = 0;
  const checks = wf.nodes.filter((n) => n.kind === 'check');
  for (const n of checks) {
    const agent = run.get(n.id);
    const v = n.run ? byId.get(n.id) : undefined;
    let state: RowState = 'pending';
    let source: ReportRow['source'] = null;
    if (v) {
      state = v.ok ? 'pass' : 'fail';
      source = 'cockpit';
    } else if (agent?.mark === 'failed') {
      state = 'fail';
      source = 'agent';
    } else if (agent?.mark === 'done') {
      // Only the agent says so: a pass without a command, or a command not re-run yet.
      state = n.run ? 'claimed' : 'pass';
      source = 'agent';
    }
    if (state === 'pass') passed++;
    const disagrees = !!v && !!agent && (agent.mark === 'done') !== v.ok;
    const ev = o.evidence.find((f) => f.split('/').pop()!.replace(/\.[^.]*$/, '') === n.id) ?? null;
    const row: ReportRow = { id: n.id, text: n.text, state, source, note: agent?.text || null, disagrees, output: v ? v.tail : null, evidence: ev, evidenceKind: n.evidence, run: n.run };
    const failing = state === 'fail' || disagrees;
    if (n.show === 'never' || (n.show === 'on-fail' && !failing && state !== 'pending')) hidden++;
    else rows.push(row);
  }

  let waitingAt: string | null = null;
  let seenOpen = false;
  const nodes = wf.nodes.map((n) => {
    const e = run.get(n.id);
    const v = n.kind === 'check' && n.run ? byId.get(n.id) : undefined;
    let state: WorkflowStatus['nodes'][number]['state'] = 'todo';
    if (v && !v.ok) state = 'fail';
    else if (e?.mark === 'failed') state = 'fail';
    else if (e?.mark === 'waiting') {
      state = 'wait';
      waitingAt ??= n.text;
    } else if (e?.mark === 'done') state = 'done';
    // The first node without a mark is where the agent is, while it works.
    if (state === 'todo' && !seenOpen) {
      seenOpen = true;
      if (o.working) state = 'now';
    }
    return { id: n.id, kind: n.kind, label: short(n.text || n.id), state };
  });
  const complete = wf.nodes.length > 0 && wf.nodes.every((n) => run.has(n.id) && run.get(n.id)!.mark !== 'waiting');
  const withCmd = checks.filter((n) => n.run);
  const stale = !o.verified || (o.runChangedAt !== null && o.runChangedAt > o.verified.at);
  return {
    name: wf.name,
    autonomy: autonomy(wf).label,
    nodes,
    rows,
    hidden,
    passed,
    total: checks.length,
    complete,
    needsVerify: complete && withCmd.length > 0 && stale,
    verifiedAt: o.verified?.at ?? null,
    waitingAt,
  };
}

/** The headline while a workflow runs: what it says, whose turn it is. */
export function workflowHeadline(s: WorkflowStatus, working: boolean, approval: 'new' | 'changed' | null = null): { tone: 'you' | 'busy' | 'idle' | 'done'; text: string } {
  const failed = s.rows.find((r) => r.state === 'fail' || r.disagrees);
  if (s.waitingAt) return { tone: 'you', text: `Waits at “${s.waitingAt}”` };
  if (working) {
    const now = s.nodes.find((n) => n.state === 'now');
    return { tone: 'busy', text: now ? `${s.name}: ${now.label}` : `${s.name} is running` };
  }
  // SAFE-1: nothing runs until I have seen the commands, so nothing can be verified either.
  if (s.complete && approval) return { tone: 'you', text: approval === 'changed' ? 'Checks changed: they wait for your approval' : 'Checks wait for your approval' };
  if (failed) return { tone: 'you', text: `Check failed: ${failed.text}` };
  if (s.complete && s.needsVerify) return { tone: 'busy', text: 'Verifying the checks…' };
  if (s.complete) return { tone: 'done', text: s.total ? `Verified: ${s.passed}/${s.total} checks pass` : `${s.name} is through` };
  return { tone: 'idle', text: `${s.name} stopped before the end` };
}

// ---------- the one I start from ----------

export const DEFAULT_WORKFLOW = `---
name: Dependency update
about: Bump a package, keep everything green, open a draft PR. I only look at the checks.
nodes:
  - step: Update the package the ticket names to the version it asks for (latest if it says none). Read the changelog for breaking changes.
    id: bump
  - step: Fix what the update broke. Keep the change to what the update needs.
    id: fix
  - check: Types are clean
    id: types
    run: npm run typecheck
    show: on-fail
    loop: fix
    max: 3
  - check: Tests pass
    id: tests
    run: npm test
    loop: fix
    max: 3
  - check: The lockfile has the new version
    id: lockfile
    evidence: diff
    show: on-fail
  - gate: Before the PR
    id: before-pr
    stop: on-fail
  - step: /open-pr {KEY}
    id: pr
---

Don't touch unrelated dependencies. If the changelog mentions a migration, note it in run.md.
`;
