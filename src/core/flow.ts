/**
 * The fixed flow of a work item (COCKPIT-4): spec → work → done. The spec is written with `/spec`;
 * after my ok the agent decides what to do and when. Nothing else is a phase.
 */
export const SPEC = 'spec';
export const WORK = 'work';
export const DONE = 'done';
export type Phase = typeof SPEC | typeof WORK | typeof DONE;
export const PHASES: Phase[] = [SPEC, WORK];

/** FLOW-4: an item saved with an old phase still loads. Empty or spec → spec, done → done, the rest → work. */
export function normalizePhase(phase: string | null | undefined): Phase {
  const p = (phase ?? '').trim();
  if (p === DONE) return DONE;
  if (!p || p === SPEC) return SPEC;
  return WORK;
}

export const workPrompt = (key: string) => `Work on ${key}: build it from .work/${key}/spec.md.`;

/** What the card offers in one line. */
export type NextStep =
  | { kind: 'skill'; phase: typeof SPEC; command: string; label: string }
  | { kind: 'ticket'; phase: typeof SPEC; label: string }
  | { kind: 'prompt'; phase: typeof WORK; command: string; label: string }
  | { kind: 'done'; label: string };

/** COCKPITCOCKP-1 TICK-1: /spec reads ticket.md, so without ticket text it isn't offered. */
export function nextStep(phase: string, key: string, hasTicket = true): NextStep {
  const p = normalizePhase(phase);
  if (p === SPEC && !hasTicket) return { kind: 'ticket', phase: SPEC, label: 'No ticket yet' };
  if (p === SPEC) return { kind: 'skill', phase: SPEC, command: `/spec ${key}`, label: 'next: /spec' };
  if (p === WORK) return { kind: 'prompt', phase: WORK, command: workPrompt(key), label: 'work: up to the agent' };
  return { kind: 'done', label: 'done · archive' };
}

export interface Move {
  phase: Phase;
  /** What goes into the log. */
  what: string;
}

/** FLOW-2, FLOW-3: "approve spec" moves to work, "done" moves work to done. Nothing checks the move. */
export function phaseDone(phase: string): Move | null {
  const p = normalizePhase(phase);
  if (p === SPEC) return { phase: WORK, what: 'spec · approved → work' };
  if (p === WORK) return { phase: DONE, what: 'work · done' };
  return null;
}

/** Move to any step, back or ahead (from the detail dialog). */
export function moveTo(from: string, to: string): Move | null {
  if (to !== SPEC && to !== WORK && to !== DONE) return null;
  return { phase: to, what: `${normalizePhase(from)} → ${to} (moved)` };
}

/** The button text for "this step is finished". */
export const doneLabel = (phase: string) => (normalizePhase(phase) === SPEC ? 'approve spec' : 'done');

/** cockpit.md as it lands in the data folder: `{{DATA}}` becomes that folder, with forward slashes. */
export const cockpitMd = (template: string, dataDir: string) => template.replace(/\{\{DATA\}\}/g, dataDir.replace(/\\/g, '/'));
