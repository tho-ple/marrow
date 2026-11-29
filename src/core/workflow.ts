/**
 * Workflows (COCKPIT-8): how I describe to an agent what a kind of task needs, from ticket to
 * PR, and which verifications I want to see and when. A workflow isn't a program: steps are
 * instructions the agent carries out as it sees fit. Checks are recorded by `cockpit-cli
 * verify`, which runs the check's command itself, so what I see is a result and not a claim.
 *
 * The file is the source: `<repo>/.work/workflows/<id>.md` or `<data>/workflows/<id>.md`, YAML
 * front matter for the nodes, free notes below. Cockpit's editor reads and writes the same file.
 * A run keeps a copy as `.work/<KEY>/workflow.md` and its record in `.work/<KEY>/run.json`.
 */
import { parse, stringify } from 'yaml';
import type { Headline, StripStep } from './steps';

export type NodeKind = 'step' | 'check' | 'gate';
/** Whether a check shows in my report: always, only when it fails, or only as a count. */
export type Show = 'always' | 'on-fail' | 'never';
/** When I see it: right away (the run pauses), or in the report at the end. */
export type When = 'now' | 'end';

export interface WfNode {
  kind: NodeKind;
  id: string;
  /** step: what the agent does. check: the evidence it attaches (when there is no command). gate: what I want to see. */
  text: string;
  /** check: the command whose exit code decides. */
  run: string | null;
  show: Show;
  when: When;
  /** step: repeat it until this check passes. */
  until: string | null;
  /** step with `until`: at most this many rounds. */
  max: number;
}

export interface Workflow {
  id: string;
  name: string;
  description: string;
  nodes: WfNode[];
  /** The markdown under the front matter: told to the agent as it is. */
  notes: string;
}

export const WORKFLOWS_DIR = 'workflows';
export const WF_FILE = 'workflow.md';
export const RUN_FILE = 'run.json';
const SHOWS: Show[] = ['always', 'on-fail', 'never'];
const WHENS: When[] = ['now', 'end'];
const ID = /^[a-z0-9][a-z0-9-_]*$/i;

export const newNode = (kind: NodeKind, id: string): WfNode => ({ kind, id, text: '', run: null, show: kind === 'check' ? 'on-fail' : 'always', when: 'end', until: null, max: 3 });

/** A workflow file name from a name: "Dependency update" → "dependency-update". */
export const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'workflow';

// ---------- the file ----------

export type ParseResult = { ok: true; wf: Workflow } | { ok: false; error: string };

const FRONT = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/;

export function parseWorkflow(id: string, text: string): ParseResult {
  const m = FRONT.exec(text);
  if (!m) return { ok: false, error: 'no front matter: the file starts with --- and the nodes' };
  let data: Record<string, unknown>;
  try {
    data = (parse(m[1]) ?? {}) as Record<string, unknown>;
  } catch (e) {
    return { ok: false, error: String((e as Error).message).split('\n')[0] };
  }
  const list = data.nodes ?? [];
  if (!Array.isArray(list)) return { ok: false, error: '"nodes:" must be a list' };
  const nodes: WfNode[] = [];
  for (const raw of list) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const kind = (['step', 'check', 'gate'] as const).find((k) => typeof r[k] === 'string');
    if (!kind) return { ok: false, error: 'every node starts with step:, check: or gate: and its id' };
    const n = newNode(kind, String(r[kind]).trim());
    const str = (k: string) => (typeof r[k] === 'string' ? (r[k] as string).trim() : typeof r[k] === 'number' ? String(r[k]) : '');
    n.text = kind === 'step' ? str('do') : kind === 'check' ? str('evidence') : str('ask');
    if (kind === 'check') {
      n.run = str('run') || null;
      if (r.show !== undefined) n.show = r.show as Show;
      if (r.when !== undefined) n.when = r.when as When;
    }
    if (kind === 'step') {
      n.until = str('until') || null;
      if (r.max !== undefined) n.max = Number(r.max);
    }
    nodes.push(n);
  }
  const wf: Workflow = { id, name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : id, description: typeof data.description === 'string' ? data.description.trim() : '', nodes, notes: (m[2] ?? '').trim() };
  const problems = validate(wf);
  return problems.length ? { ok: false, error: problems[0] } : { ok: true, wf };
}

/** What is wrong with a workflow, first problem first. The editor shows these as I type. */
export function validate(wf: Workflow): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  wf.nodes.forEach((n, i) => {
    if (!ID.test(n.id)) out.push(`node ${i + 1}: the id "${n.id}" needs letters, digits or - only`);
    else if (seen.has(n.id)) out.push(`"${n.id}" is used twice`);
    seen.add(n.id);
    if (n.kind === 'step' && !n.text.trim()) out.push(`step "${n.id}" says nothing to do`);
    if (n.kind === 'gate' && !n.text.trim()) out.push(`gate "${n.id}" says nothing to show`);
    if (n.kind === 'check') {
      if (!n.run && !n.text.trim()) out.push(`check "${n.id}" needs a command or the evidence to attach`);
      if (!SHOWS.includes(n.show)) out.push(`check "${n.id}": show is always, on-fail or never`);
      if (!WHENS.includes(n.when)) out.push(`check "${n.id}": when is now or end`);
    }
    if (n.kind === 'step' && n.until) {
      const j = wf.nodes.findIndex((x) => x.id === n.until);
      if (j === -1 || wf.nodes[j].kind !== 'check') out.push(`step "${n.id}" repeats until "${n.until}", which isn't a check`);
      else if (j < i) out.push(`step "${n.id}" repeats until "${n.until}", which comes before it`);
      if (!Number.isInteger(n.max) || n.max < 1 || n.max > 10) out.push(`step "${n.id}": max is 1 to 10 rounds`);
    }
  });
  return out;
}

/** The file as Cockpit writes it: defaults left out, so a hand-written file stays as short. */
export function serializeWorkflow(wf: Workflow): string {
  const nodes = wf.nodes.map((n) => {
    const o: Record<string, unknown> = { [n.kind]: n.id };
    if (n.kind === 'step') {
      o.do = n.text;
      if (n.until) Object.assign(o, { until: n.until, max: n.max });
    } else if (n.kind === 'check') {
      if (n.run) o.run = n.run;
      if (n.text) o.evidence = n.text;
      if (n.show !== 'on-fail') o.show = n.show;
      if (n.when !== 'end') o.when = n.when;
    } else o.ask = n.text;
    return o;
  });
  const front = stringify({ name: wf.name, ...(wf.description ? { description: wf.description } : {}), nodes }, { lineWidth: 0 }).trimEnd();
  return `---\n${front}\n---\n${wf.notes.trim() ? `\n${wf.notes.trim()}\n` : ''}`;
}

/** Automated when nothing stops for me on success; semi when a gate or a "now" check does. */
export function autonomy(wf: Workflow): 'automated' | 'semi' {
  return wf.nodes.some((n) => n.kind === 'gate' || (n.kind === 'check' && n.when === 'now' && n.show !== 'never')) ? 'semi' : 'automated';
}

export const DEFAULT_WORKFLOW_ID = 'dependency-update';
export const DEFAULT_WORKFLOW = `---
name: Dependency update
description: Update one dependency, fix what breaks, open a draft PR. I only see the checks.
nodes:
  - step: bump
    do: Update the dependency the ticket names to the version it asks for (the latest, if it names none). Read its changelog between the two versions and write the breaking changes to .work/{KEY}/changes.md.
  - check: installs
    run: npm ls --depth=0
    show: never
  - step: fix
    do: Fix what the update breaks. Keep behaviour as it is; don't refactor beyond what the update needs.
    until: tests
    max: 3
  - check: tests
    run: npm test
    show: always
  - check: changelog
    evidence: Each breaking change from the changelog and how it was handled, or that there were none.
    show: always
  - step: pr
    do: /open-pr {KEY}
---

The repo's own CLAUDE.md applies. No new dependencies besides the one being updated.
`;

// ---------- what the agent gets ----------

const fill = (s: string, key: string) => s.replace(/\{KEY\}/g, key);
const q = (s: string) => `"${s.replace(/"/g, '\\"')}"`;

export interface CompileContext {
  key: string;
  /** Where cockpit-cli.js is. */
  cli: string;
  /** The repo that holds .work/<KEY>. */
  repo: string;
}

/** The instructions a run starts with. Each node becomes one numbered line; then how to record. */
export function compileWorkflow(wf: Workflow, c: CompileContext): string {
  const cli = (cmd: string, id: string, rest = '') => `node ${q(c.cli)} ${cmd} ${c.key} ${id} --repo ${q(c.repo)}${rest ? ' ' + rest : ''}`;
  const lines: string[] = [];
  lines.push(`Run the workflow "${wf.name}" for ${c.key}. Its source is .work/${c.key}/${WF_FILE}; this is what it says.`);
  if (wf.description) lines.push('', wf.description);
  lines.push('', 'Steps, in order:');
  wf.nodes.forEach((n, i) => {
    const no = `${i + 1}.`;
    if (n.kind === 'step') {
      const loop = n.until ? ` Then go on to check \`${n.until}\`; when it fails, come back here. At most ${n.max} round${n.max === 1 ? '' : 's'}.` : '';
      lines.push(`${no} step \`${n.id}\`: ${fill(n.text, c.key)}${loop}`);
      lines.push(`   Done: ${cli('step', n.id, '"<one line: what you did>"')}`);
    } else if (n.kind === 'check') {
      if (n.run) {
        lines.push(`${no} check \`${n.id}\`: ${cli('verify', n.id)}`);
        lines.push(`   It runs \`${fill(n.run, c.key)}\` itself and records the result. Don't run that command in its place.${n.text ? ` Also attach: ${fill(n.text, c.key)} (add --evidence "<path or one line>")` : ''}`);
      } else {
        lines.push(`${no} check \`${n.id}\`: ${fill(n.text, c.key)}`);
        lines.push(`   Record it: ${cli('verify', n.id, '--evidence "<path or one line>"')}; add --failed when it doesn't hold.`);
      }
    } else {
      lines.push(`${no} gate \`${n.id}\`: stop for me. ${fill(n.text, c.key)}`);
      lines.push(`   Record it: ${cli('gate', n.id)}, then end your turn. I continue you.`);
    }
  });
  lines.push(
    '',
    `Record every node with the command under it: Cockpit shows me only what these record. Don't write .work/${c.key}/${RUN_FILE} yourself.`,
    'verify tells you what comes next: go on, go back to a step, or STOP. STOP means end your turn and wait; never work around a failed check.',
    'Between the nodes, work as you see fit. Ask me nothing; the workflow says where I come in.',
  );
  if (wf.notes) lines.push('', 'Notes:', fill(wf.notes, c.key));
  return lines.join('\n');
}

// ---------- the run ----------

export interface RunEvent {
  at: string;
  node: string;
  kind: 'step' | 'check' | 'gate' | 'pass';
  ok?: boolean;
  /** Who decided a check: its command, the agent's word, or me. */
  by?: 'command' | 'agent' | 'me';
  summary?: string;
  command?: string;
  code?: number | null;
  /** The end of the command's output. */
  output?: string;
  ms?: number;
  evidence?: string;
  /** The run stopped here for me: a gate, a "now" check (pause), or a failed check (stop). */
  halt?: 'gate' | 'pause' | 'stop';
}

export interface RunFile {
  workflow: string;
  name: string;
  started: string;
  events: RunEvent[];
}

export function parseRun(text: string | null): RunFile | null {
  if (!text) return null;
  try {
    const r = JSON.parse(text) as RunFile;
    return r && Array.isArray(r.events) ? r : null;
  } catch {
    return null;
  }
}

export const newRun = (wf: Workflow, now: Date): RunFile => ({ workflow: wf.id, name: wf.name, started: now.toISOString(), events: [] });

/** What verify tells the agent after a check, and whether the run halts there. */
export interface Next {
  say: string;
  halt?: 'pause' | 'stop';
}

export function afterCheck(wf: Workflow, run: RunFile, id: string, ok: boolean): Next {
  const node = wf.nodes.find((n) => n.id === id)!;
  if (!ok) {
    const loop = wf.nodes.find((n) => n.kind === 'step' && n.until === id);
    const rounds = run.events.filter((e) => e.kind === 'check' && e.node === id).length + 1;
    if (loop && rounds < loop.max) return { say: `FAILED · round ${rounds} of ${loop.max}: go back to step \`${loop.id}\`, then verify ${id} again.` };
    return { say: `STOP · check ${id} failed${loop ? ` after ${rounds} rounds` : ''}. End your turn; it's my call now.`, halt: 'stop' };
  }
  if (node.when === 'now' && node.show !== 'never') return { say: `passed · STOP: I want to see this one now. End your turn; I continue you.`, halt: 'pause' };
  const next = wf.nodes[wf.nodes.indexOf(node) + 1];
  return { say: `passed · go on${next ? ` with ${next.kind} \`${next.id}\`` : ': that was the last node'}.` };
}

export type NodeState = 'done' | 'failed' | 'now' | 'todo' | 'wait';

export interface NodeView {
  id: string;
  kind: NodeKind;
  state: NodeState;
  /** A short word next to the label: "round 2", "exit 1". */
  note: string | null;
}

export interface ReportEntry {
  id: string;
  /** null: not run yet. */
  ok: boolean | null;
  by: RunEvent['by'] | null;
  command: string | null;
  code: number | null;
  output: string | null;
  evidence: string | null;
  ms: number | null;
  at: string | null;
  /** What the check asks for, when it has no command. */
  asks: string;
  /** How many times it ran. */
  runs: number;
}

export type RunStatus = 'running' | 'waiting' | 'stopped' | 'finished' | 'idle';

export interface RunSummary {
  workflow: string;
  name: string;
  status: RunStatus;
  nodes: NodeView[];
  /** Where the run stopped for me. */
  halted: { node: string; kind: 'gate' | 'pause' | 'stop'; text: string } | null;
  /** Checks I asked to see. */
  report: ReportEntry[];
  /** Checks set to `show: never`: counted, not shown. */
  hidden: { passed: number; failed: number; open: number };
  checks: { passed: number; total: number };
  /** The node the agent is on (or would go on with). */
  current: string | null;
}

export function summarizeRun(wf: Workflow, run: RunFile, working: boolean): RunSummary {
  const last = (id: string, kinds: RunEvent['kind'][]) => [...run.events].reverse().find((e) => e.node === id && kinds.includes(e.kind));
  const tail = run.events[run.events.length - 1];
  const halt = tail?.halt ? tail : undefined;
  const nodes: NodeView[] = wf.nodes.map((n) => {
    if (n.kind === 'step') {
      const done = run.events.filter((e) => e.kind === 'step' && e.node === n.id).length;
      return { id: n.id, kind: n.kind, state: done ? 'done' : 'todo', note: done > 1 ? `round ${done}` : null };
    }
    if (n.kind === 'check') {
      const e = last(n.id, ['check']);
      return { id: n.id, kind: n.kind, state: !e ? 'todo' : e.ok ? 'done' : 'failed', note: e && !e.ok && e.code !== undefined && e.code !== null ? `exit ${e.code}` : null };
    }
    const e = last(n.id, ['gate', 'pass']);
    return { id: n.id, kind: n.kind, state: !e ? 'todo' : e.kind === 'pass' ? 'done' : 'wait', note: null };
  });
  // The node to go on with: after the last thing recorded, or back to the loop's step after a failed check.
  let current: string | null = null;
  const lastRecorded = [...run.events].reverse().find((e) => e.kind !== 'pass');
  if (lastRecorded) {
    const i = wf.nodes.findIndex((n) => n.id === lastRecorded.node);
    const loop = lastRecorded.kind === 'check' && !lastRecorded.ok ? wf.nodes.find((n) => n.until === lastRecorded.node) : undefined;
    current = loop && !lastRecorded.halt ? loop.id : (wf.nodes[i + 1]?.id ?? null);
    if (lastRecorded.halt) current = lastRecorded.node;
  } else current = wf.nodes[0]?.id ?? null;
  const allDone = nodes.every((n) => n.state === 'done');
  const status: RunStatus = halt ? (halt.halt === 'stop' ? 'stopped' : 'waiting') : allDone && nodes.length ? 'finished' : working ? 'running' : 'idle';
  if (status === 'running' && current) {
    const nv = nodes.find((n) => n.id === current);
    if (nv && nv.state !== 'failed') nv.state = 'now';
  }
  const report: ReportEntry[] = [];
  const hidden = { passed: 0, failed: 0, open: 0 };
  let passed = 0;
  const checks = wf.nodes.filter((n) => n.kind === 'check');
  for (const n of checks) {
    const e = last(n.id, ['check']);
    if (e?.ok) passed++;
    const failed = !!e && !e.ok;
    // A failure always shows, whatever `show` says; otherwise only "always" checks do.
    if (n.show !== 'always' && !failed) {
      if (e) hidden.passed++;
      else hidden.open++;
      continue;
    }
    if (n.show === 'never') hidden.failed++;
    report.push({
      id: n.id,
      ok: e ? !!e.ok : null,
      by: e?.by ?? null,
      command: e?.command ?? (n.run ? n.run : null),
      code: e?.code ?? null,
      output: e?.output ?? null,
      evidence: e?.evidence ?? null,
      ms: e?.ms ?? null,
      at: e?.at ?? null,
      asks: n.text,
      runs: run.events.filter((x) => x.kind === 'check' && x.node === n.id).length,
    });
  }
  const haltNode = halt ? wf.nodes.find((n) => n.id === halt.node) : undefined;
  return {
    workflow: wf.id,
    name: wf.name,
    status,
    nodes,
    halted: halt && haltNode ? { node: halt.node, kind: halt.halt!, text: haltNode.kind === 'gate' ? haltNode.text : halt.halt === 'stop' ? `check ${halt.node} failed` : `check ${halt.node} passed; you wanted to see it` } : null,
    report,
    hidden,
    checks: { passed, total: checks.length },
    current,
  };
}

/** The run's nodes as chips of the overview strip. */
export function runStrip(s: RunSummary): StripStep[] {
  return s.nodes.map((n) => ({
    kind: n.kind,
    id: n.id,
    label: n.id,
    state: n.state,
    rel: null,
    changed: false,
    note: n.note ?? (s.halted?.node === n.id && s.halted.kind === 'pause' ? 'look' : null),
    run: null,
  }));
}

/**
 * The headline while a workflow runs. A session that waits for input still comes first: that is
 * the base headline's call.
 */
export function runHeadline(s: RunSummary, base: Headline): Headline {
  if (base.text === 'A session waits for your input') return base;
  const at = s.current ? ` · ${s.current} (${s.nodes.findIndex((n) => n.id === s.current) + 1}/${s.nodes.length})` : '';
  switch (s.status) {
    case 'running':
      return { tone: 'busy', text: `Running ${s.name}${at}`, action: 'go-to-session' };
    case 'waiting':
      return { tone: 'you', text: s.halted!.kind === 'gate' ? `${s.name} waits for you: ${s.halted!.text}` : `${s.name} waits: ${s.halted!.text}`, action: 'continue-workflow' };
    case 'stopped':
      return { tone: 'you', text: `${s.name} stopped: ${s.halted!.text}`, action: 'continue-workflow' };
    case 'finished':
      // Finished means every node is recorded, so every check passed.
      return { tone: 'done', text: `${s.name} finished · ${s.checks.passed}/${s.checks.total} checks passed`, action: null };
    default:
      if (s.nodes.every((n) => n.state === 'todo')) return { tone: 'idle', text: `${s.name} is set up · nothing recorded yet`, action: base.action === 'go-to-session' ? 'go-to-session' : 'continue-workflow' };
      return { tone: 'idle', text: `${s.name} stopped before it finished${at}`, action: 'continue-workflow' };
  }
}

/** What a session gets when I let a halted or idle run go on. `full` is the compiled workflow, for a fresh session. */
export function continuePrompt(wf: Workflow, s: RunSummary, key: string, full: string | null): string {
  const done = s.nodes.filter((n) => n.state === 'done').map((n) => n.id);
  const why = !s.halted
    ? `The run of "${wf.name}" for ${key} stopped before it finished.`
    : s.halted.kind === 'gate'
      ? `I looked at gate \`${s.halted.node}\` of "${wf.name}" for ${key}: go on.`
      : s.halted.kind === 'pause'
        ? `I looked at check \`${s.halted.node}\` of "${wf.name}" for ${key}: go on.`
        : `Check \`${s.halted.node}\` of "${wf.name}" for ${key} failed and I want you to go on: fix the cause, then verify it again.`;
  const next = s.halted?.kind === 'stop' ? s.halted.node : s.halted ? (wf.nodes[wf.nodes.findIndex((n) => n.id === s.halted!.node) + 1]?.id ?? null) : s.current;
  const out = [why, done.length ? `Done so far: ${done.join(', ')}.` : 'Nothing is recorded yet.', next ? `Continue with \`${next}\`.` : 'Every node is recorded; check that nothing is left.'];
  return full ? `${out.join(' ')}\n\n${full}` : out.join(' ');
}
