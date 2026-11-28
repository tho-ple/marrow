import type { StatusFile } from './status';
import { DONE } from './workflow';
import { parseTask, type LogEntry } from './task';
import { stepName } from './sessions';

/**
 * The registry of work items Cockpit knows (`items.json`). It lists where each one lives and
 * whether it's archived, so the board never has to scan folders or open archived files.
 */
export interface ItemRef {
  key: string;
  repo: string;
  /** Kept so the archive view can list items without reading them. */
  title: string;
  archivedAt: string | null;
}

export interface Registry {
  items: ItemRef[];
}

export const emptyRegistry = (): Registry => ({ items: [] });

export const refId = (r: Pick<ItemRef, 'key' | 'repo'>) => `${r.repo.toLowerCase()}|${r.key}`;

export function addItem(reg: Registry, ref: Omit<ItemRef, 'archivedAt'>): Registry {
  const rest = reg.items.filter((i) => refId(i) !== refId(ref));
  return { items: [...rest, { ...ref, archivedAt: null }] };
}

export const activeItems = (reg: Registry) => reg.items.filter((i) => !i.archivedAt);
export const archivedItems = (reg: Registry) => reg.items.filter((i) => i.archivedAt);

/** Archive is offered once the last phase is done (ATT-7). */
export const canArchive = (phase: string) => phase === DONE;

export function archive(reg: Registry, id: string, now: string, title?: string): Registry {
  return { items: reg.items.map((i) => (refId(i) === id ? { ...i, archivedAt: now, title: title ?? i.title } : i)) };
}

export function restore(reg: Registry, id: string): Registry {
  return { items: reg.items.map((i) => (refId(i) === id ? { ...i, archivedAt: null } : i)) };
}

// ---------- detail (ATT-6) ----------

export interface Step {
  session: string;
  name: string;
  live: boolean;
  status: StatusFile['status'];
  startedAt: string;
  endedAt: string | null;
  cwd: string;
  phase: string | null;
}

export interface Detail {
  steps: Step[];
  log: LogEntry[];
}

/** All steps of a work item, live and closed, oldest first, plus its log. */
export function buildDetail(live: StatusFile[], closed: StatusFile[], taskMd: string, names: Record<string, string>): Detail {
  const seen = new Set<string>();
  const steps: Step[] = [];
  for (const [list, isLive] of [
    [live, true],
    [closed, false],
  ] as const) {
    for (const s of list) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      steps.push({
        session: s.id,
        name: stepName(s, names),
        live: isLive && s.status !== 'ended',
        status: isLive ? s.status : 'ended',
        startedAt: s.startedAt,
        endedAt: isLive ? null : (s.endedAt ?? s.updatedAt),
        cwd: s.cwd,
        phase: s.phase,
      });
    }
  }
  steps.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  return { steps, log: parseTask(taskMd).log };
}

// ---------- one active work item per repo and branch (WIP-1) ----------

/**
 * Work items on the same branch write their specs against the same code: run two at once and
 * the second one's spec goes stale when the first lands. So each (repo, branch) has one
 * active item; the rest wait in the backlog. A worktree is its own folder, so its own slot.
 */
export type ItemStatus = 'active' | 'backlog';

/** `state: backlog` in task.md; anything else (or nothing, for older items) is active. */
export const itemStatus = (front: Partial<Record<string, string>>): ItemStatus => (front.state === 'backlog' ? 'backlog' : 'active');

export const slotOf = (repo: string, branch: string) => `${repo.toLowerCase()}|${branch || ''}`;

export interface SlotItem {
  id: string;
  slot: string;
  status: ItemStatus;
  phase: string;
}

/** Items that hold the slot: active and not done. */
export const holdsSlot = (i: Pick<SlotItem, 'status' | 'phase'>) => i.status === 'active' && i.phase !== DONE;

/** The other items holding the same slot as `id`. */
export function slotHolders(items: SlotItem[], id: string, slot: string): string[] {
  return items.filter((i) => i.id !== id && i.slot === slot && holdsSlot(i)).map((i) => i.id);
}
