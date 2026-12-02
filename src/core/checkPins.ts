/**
 * SAFE-1: Marrow runs a workflow's check commands without asking, but the file they are in
 * (.work/<KEY>/workflow.md) is the agent's to write, or comes with a cloned repo. So the commands
 * are pinned in the data folder when I start the workflow, and only pinned text is ever run.
 */
import { createHash } from 'node:crypto';
import type { Workflow } from './workflows';

export interface CheckCmd {
  id: string;
  run: string;
}
/** Per work item: the commands I agreed to, in order. */
export type CheckPins = Record<string, CheckCmd[]>;

export const checkCommands = (wf: Workflow): CheckCmd[] => wf.nodes.filter((n) => n.kind === 'check' && n.run).map((n) => ({ id: n.id, run: n.run! }));

/** What I approve, exactly: an approval only counts for the commands that were on screen. */
export const commandsHash = (cmds: CheckCmd[]) => createHash('sha256').update(JSON.stringify(cmds.map((c) => [c.id, c.run]))).digest('hex');

export interface CheckChange {
  id: string;
  /** null: the pin doesn't have it (a new check). */
  old: string | null;
  /** null: it was taken out. */
  now: string | null;
}

export interface CheckApproval {
  /** new: nothing was ever approved here; changed: not what I approved. */
  why: 'new' | 'changed';
  changes: CheckChange[];
  hash: string;
}

/** null: what would run is what I approved (or there is nothing to run and never was). */
export function needsApproval(pin: CheckCmd[] | undefined, now: CheckCmd[]): CheckApproval | null {
  if (!pin && now.length === 0) return null;
  if (pin && commandsHash(pin) === commandsHash(now)) return null;
  const old = new Map((pin ?? []).map((c) => [c.id, c.run]));
  const cur = new Map(now.map((c) => [c.id, c.run]));
  const ids = [...new Set([...cur.keys(), ...old.keys()])];
  return { why: pin ? 'changed' : 'new', changes: ids.map((id) => ({ id, old: old.get(id) ?? null, now: cur.get(id) ?? null })), hash: commandsHash(now) };
}

export function parsePins(text: string | null): CheckPins {
  try {
    const v = JSON.parse(text ?? '{}') as unknown;
    if (!v || typeof v !== 'object') return {};
    const ok = (c: unknown): c is CheckCmd => !!c && typeof (c as CheckCmd).id === 'string' && typeof (c as CheckCmd).run === 'string';
    return Object.fromEntries(Object.entries(v).filter(([, cs]) => Array.isArray(cs) && cs.every(ok))) as CheckPins;
  } catch {
    return {};
  }
}
