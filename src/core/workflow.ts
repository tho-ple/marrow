import { LineCounter, parseDocument } from 'yaml';

export interface Phase {
  id: string;
  skill: string | null;
  tool: string | null;
  review: boolean;
  /**
   * A deterministic check Cockpit runs when "phase done" lands on this phase. It passes →
   * the phase is passed and logged without starting Claude. `cockpit <cmd>` runs Cockpit's own
   * CLI in-process; anything else runs as a shell command with COCKPIT_TICKET set.
   */
  auto: string | null;
}

export interface Track {
  id: string;
  phases: Phase[];
}

export interface Workflow {
  tracks: Track[];
}

export type WorkflowResult = { ok: true; workflow: Workflow } | { ok: false; error: string };

const PHASE_KEYS = new Set(['id', 'skill', 'tool', 'review', 'auto']);
const TRACK_KEYS = new Set(['phases']);

/** Reads `workflow.yaml` (FLOW-3). Errors name the line, so a broken file is easy to fix. */
export function parseWorkflow(text: string): WorkflowResult {
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, keepSourceTokens: false });
  if (doc.errors.length > 0) {
    const e = doc.errors[0];
    return { ok: false, error: `line ${e.linePos?.[0]?.line ?? '?'}: ${e.message.split('\n')[0]}` };
  }
  const lineOf = (node: unknown): string => {
    const range = (node as { range?: [number, number, number] } | null)?.range;
    return range ? `line ${lc.linePos(range[0]).line}: ` : '';
  };

  const tracksNode = doc.get('tracks', true) as { items?: Array<{ key: unknown; value: unknown }> } | undefined;
  if (!tracksNode || !Array.isArray(tracksNode.items) || tracksNode.items.length === 0) {
    return { ok: false, error: 'workflow.yaml needs a "tracks:" map with at least one track' };
  }

  const tracks: Track[] = [];
  for (const pair of tracksNode.items) {
    const keyNode = pair.key as { value?: unknown };
    const trackId = String(keyNode?.value ?? '');
    const tnode = pair.value as { items?: Array<{ key: { value: unknown }; value: unknown }>; toJSON?: () => unknown } | null;
    const tjson = (tnode?.toJSON?.() ?? null) as Record<string, unknown> | null;
    if (!tjson || typeof tjson !== 'object') return { ok: false, error: `${lineOf(pair.key)}track "${trackId}" needs "phases:"` };
    for (const k of Object.keys(tjson)) {
      if (!TRACK_KEYS.has(k)) return { ok: false, error: `${lineOf(pair.key)}track "${trackId}": unknown key "${k}"` };
    }
    const phasesNode = (tnode as unknown as { get: (k: string, keep: boolean) => unknown }).get('phases', true) as
      | { items?: unknown[] }
      | undefined;
    const items = phasesNode?.items;
    if (!Array.isArray(items) || items.length === 0) {
      return { ok: false, error: `${lineOf(pair.key)}track "${trackId}" needs at least one phase` };
    }
    const phases: Phase[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      const p = ((item as { toJSON?: () => unknown }).toJSON?.() ?? null) as Record<string, unknown> | null;
      const where = lineOf(item);
      if (!p || typeof p !== 'object' || Array.isArray(p)) return { ok: false, error: `${where}track "${trackId}": a phase must be a map` };
      for (const k of Object.keys(p)) {
        if (!PHASE_KEYS.has(k)) return { ok: false, error: `${where}track "${trackId}": unknown key "${k}"` };
      }
      if (typeof p.id !== 'string' || !p.id.trim()) return { ok: false, error: `${where}track "${trackId}": phase without "id"` };
      const id = p.id.trim();
      if (seen.has(id)) return { ok: false, error: `${where}track "${trackId}": phase "${id}" appears twice` };
      seen.add(id);
      if (p.skill !== undefined && typeof p.skill !== 'string') return { ok: false, error: `${where}phase "${id}": "skill" must be text` };
      if (p.tool !== undefined && typeof p.tool !== 'string') return { ok: false, error: `${where}phase "${id}": "tool" must be text` };
      if (p.skill && p.tool) return { ok: false, error: `${where}phase "${id}": use "skill" or "tool", not both` };
      if (p.review !== undefined && typeof p.review !== 'boolean') return { ok: false, error: `${where}phase "${id}": "review" must be true or false` };
      if (p.auto !== undefined && typeof p.auto !== 'string') return { ok: false, error: `${where}phase "${id}": "auto" must be text` };
      phases.push({
        id,
        skill: (p.skill as string) || null,
        tool: (p.tool as string) || null,
        review: p.review === true,
        auto: (p.auto as string)?.trim() || null,
      });
    }
    tracks.push({ id: trackId, phases });
  }
  return { ok: true, workflow: { tracks } };
}

export const DONE = 'done';

export function findTrack(wf: Workflow, track: string): Track | null {
  return wf.tracks.find((t) => t.id === track) ?? null;
}

export function findPhase(wf: Workflow, track: string, phase: string): Phase | null {
  return findTrack(wf, track)?.phases.find((p) => p.id === phase) ?? null;
}

export function isReviewPhase(wf: Workflow, track: string, phase: string): boolean {
  return findPhase(wf, track, phase)?.review ?? false;
}

/** What the card offers in one line (FLOW-10, FLOW-11). */
export type NextStep =
  | { kind: 'skill'; phase: string; command: string; label: string }
  | { kind: 'tool'; phase: string; command: string; label: string }
  | { kind: 'manual'; phase: string; label: string }
  | { kind: 'done'; label: string }
  | { kind: 'unknown'; label: string };

export function nextStep(wf: Workflow, track: string, phase: string, key: string): NextStep {
  if (phase === DONE) return { kind: 'done', label: 'done · archive' };
  const p = findPhase(wf, track, phase);
  if (!p) return { kind: 'unknown', label: `phase "${phase}" is not in track "${track}"` };
  if (p.skill) {
    const command = `${p.skill} ${key}`;
    return { kind: 'skill', phase: p.id, command, label: `next: ${p.skill}` };
  }
  if (p.tool) return { kind: 'tool', phase: p.id, command: p.tool, label: `${p.id}: ${p.tool}` };
  return { kind: 'manual', phase: p.id, label: `${p.id}: my work` };
}

export interface Move {
  track: string;
  phase: string;
  /** What goes into the log. */
  what: string;
}

/** "Phase done" (FLOW-5): to the next phase, or to done after the last one. */
export function phaseDone(wf: Workflow, track: string, phase: string): Move {
  const t = findTrack(wf, track);
  const i = t ? t.phases.findIndex((p) => p.id === phase) : -1;
  const next = t && i >= 0 && i + 1 < t.phases.length ? t.phases[i + 1].id : DONE;
  return { track, phase: next, what: `${phase} · done${next === DONE ? ' · all phases done' : ` → ${next}`}` };
}

/** Move to any phase, back or skip (FLOW-6). */
export function moveTo(wf: Workflow, track: string, from: string, to: string): Move | null {
  if (to !== DONE && !findPhase(wf, track, to)) return null;
  return { track, phase: to, what: `${from} → ${to} (moved)` };
}

/** Switch track (FLOW-9): same phase id if the new track has it, else its first phase. */
export function switchTrack(wf: Workflow, from: { track: string; phase: string }, toTrack: string): Move | null {
  const t = findTrack(wf, toTrack);
  if (!t) return null;
  const same = t.phases.find((p) => p.id === from.phase);
  const phase = same ? same.id : t.phases[0].id;
  const note = same ? '' : ` (no "${from.phase}" in ${toTrack}, starts at ${phase})`;
  return { track: toTrack, phase, what: `track ${from.track} → ${toTrack}, phase ${phase}${note}` };
}

export const DEFAULT_WORKFLOW = `# Cockpit workflow: tracks → phases → skill or tool.
# skill:  a Claude Code skill; the card gets a start button that runs "<skill> <KEY>".
# tool:   a command or my own skill ("/name" runs in Claude, anything else in a shell tab).
# review: true parks the card in "In review" while nothing runs.
# auto:   a deterministic check run when "phase done" lands here; it passes → the phase is
#         passed without starting Claude. "cockpit <cmd>" is Cockpit's own CLI.
# A phase with neither is work I do myself.
# Edits apply without a restart. A repo may override this with <repo>/.work/workflow.yaml.

tracks:
  feature:
    phases:
      - { id: spec,     skill: /spec }
      - { id: arch-gate, skill: /arch-gate, auto: cockpit archgate-pre }
      - { id: testplan, skill: /testplan }
      - { id: slice }
      - { id: build,    skill: /build }
      - { id: validate, skill: /validate }
      - { id: debrief,  skill: /debrief }
      - { id: pr,       skill: /open-pr, review: true }
      - { id: review,   skill: /review, review: true }
      - { id: solution, tool: /write-solution, review: true }
  improvement:
    phases:
      - { id: spec,     skill: /spec }
      - { id: testplan, skill: /testplan }
      - { id: build,    skill: /build }
      - { id: validate, skill: /validate }
      - { id: debrief,  skill: /debrief }
      - { id: pr,       skill: /open-pr, review: true }
      - { id: review,   skill: /review, review: true }
  bug:
    phases:
      - { id: reproduce, skill: /reproduce }
      - { id: testplan, skill: /testplan }
      - { id: build,    skill: /build }
      - { id: validate, skill: /validate }
      - { id: debrief,  skill: /debrief }
      - { id: pr,       skill: /open-pr, review: true }
      - { id: review,   skill: /review, review: true }
  visual:
    phases:
      - { id: intent }
      - { id: build,    skill: /build }
      - { id: document, tool: /screenshot }
      - { id: review,   skill: /review, review: true }
`;
