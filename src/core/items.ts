import type { StatusFile } from './status';
import { DONE, normalizePhase } from './flow';
import { dropFront, parseTask, setFront, type LogEntry } from './task';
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
  /**
   * Its step when it was archived. Not "done" means work is left: the board shows it as parked,
   * still without opening the item. Missing in entries from before this was kept.
   */
  phase?: string;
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

export function archive(reg: Registry, id: string, now: string, title?: string, phase?: string): Registry {
  return { items: reg.items.map((i) => (refId(i) === id ? { ...i, archivedAt: now, title: title ?? i.title, ...(phase ? { phase } : {}) } : i)) };
}

/** Archived with work left: parked, not finished. */
export const parkedItems = (reg: Registry) => archivedItems(reg).filter((i) => i.phase && normalizePhase(i.phase) !== DONE);

export function setArchivedPhase(reg: Registry, id: string, phase: string): Registry {
  return { items: reg.items.map((i) => (refId(i) === id ? { ...i, phase } : i)) };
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

// ---------- harmonize: every item in the same shape, however it was made ----------

/** Frontmatter keys from older workflows that no longer mean anything. */
const LEGACY_KEYS = ['track', 'state'];

/** The title a doc gives itself: "# Spec: Rebrand (K-1)", "# K-1: Rebrand" or "# Rebrand". */
export function docTitle(md: string | null, key: string): string | null {
  const line = (md ?? '').split(/\r?\n/).find((l) => /^#\s+\S/.test(l));
  if (!line) return null;
  const esc = key.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
  const t = line
    .replace(/^#\s+/, '')
    .replace(/^(spec|ticket|bug|feature)\s*[:·–—-]\s*/i, '')
    .replace(new RegExp(`^${esc}\\s*[:·–—-]\\s*`), '')
    .replace(new RegExp(`\\s*\\(${esc}\\)\\s*$`), '')
    .trim();
  return t && t !== key ? t : null;
}

/** A title that is just the start of a pasted prompt: lowercase, cut off, or the bare key. */
export const looksRaw = (title: string, key: string) => !title.trim() || title === key || /^[a-zäöü]/.test(title) || title.length >= 70;

export interface HarmonizeInput {
  key: string;
  repo: string;
  md: string;
  spec: string | null;
  ticket: string | null;
}

/**
 * task.md in the one shape the board knows: key, title, phase (spec, work, done), repo and the
 * log under "# Log". Old phases fold into work, keys of old workflows go, a repo path from
 * another machine becomes this one. Returns the same text when nothing needed changing.
 */
export function harmonize(h: HarmonizeInput): { md: string; changes: string[] } {
  const changes: string[] = [];
  let md = h.md;
  if (!FRONT_RE.test(md)) {
    md = `---\nkey: ${h.key}\n---\n${md ? `\n${md.replace(/^\s+/, '')}` : ''}`;
    changes.push('task.md added');
  }
  const f = parseTask(md).front;
  const set: Record<string, string> = {};
  if (f.key !== h.key) set.key = h.key;
  const better = docTitle(h.spec, h.key) ?? docTitle(h.ticket, h.key);
  if (looksRaw(f.title, h.key) && better && better !== f.title) {
    set.title = better;
    if (f.title) changes.push('title from the docs');
  } else if (!f.title) set.title = h.key;
  const phase = normalizePhase(f.phase);
  if (f.phase !== phase) {
    set.phase = phase;
    if (f.phase) changes.push(`phase ${f.phase} → ${phase}`);
  }
  if (f.repo.toLowerCase() !== h.repo.toLowerCase()) set.repo = h.repo;
  if (Object.keys(set).length) md = setFront(md, set);
  // parseTask fills in defaults, so look at what the file itself says.
  const head = FRONT_RE.exec(md)?.[0] ?? '';
  const legacy = LEGACY_KEYS.filter((k) => new RegExp(`^${k}:`, 'm').test(head));
  if (legacy.length) {
    md = dropFront(md, legacy);
    changes.push(`${legacy.join(', ')} dropped`);
  }
  md = md.replace(/^# Gate log[ \t]*$/m, '# Log');
  return { md, changes };
}

const FRONT_RE = /^---\r?\n[\s\S]*?\r?\n---/;

// ---------- which item a session works on, when nobody said ----------

const norm = (p: string) => p.toLowerCase().replace(/[\\/]+/g, '/').replace(/\/$/, '');
/** `a` is `b` or inside it (no prefix match across folder names). */
export const within = (a: string, b: string) => norm(a) === norm(b) || norm(a).startsWith(`${norm(b)}/`);

export interface OpenItem {
  id: string;
  key: string;
  repo: string;
  /** Where its code changes happen: its own worktree, or the repo. */
  folder: string;
}

/**
 * A session started outside Marrow carries no ticket. It belongs to an item when it runs in
 * that item's own worktree, or when its first prompt names the item's key (`/spec K-1`,
 * `.work/K-1/…`, "work on K-1") and it runs in that item's repo.
 */
export function guessItem(s: { cwd: string; firstPrompt?: string | null }, items: OpenItem[]): string | null {
  const own = items.filter((i) => norm(i.folder) !== norm(i.repo) && within(s.cwd, i.folder));
  if (own.length === 1) return own[0].id;
  const p = s.firstPrompt ?? '';
  if (!p) return null;
  const named = items.filter((i) => new RegExp(`(^|[^A-Za-z0-9-])${i.key.replace(/-/g, '\-')}(?![0-9])`).test(p) && (within(s.cwd, i.repo) || within(s.cwd, i.folder)));
  return named.length === 1 ? named[0].id : null;
}

/** The items that share a working folder with `id`, and so share uncommitted changes. */
export function sharing(items: Array<OpenItem & { open: boolean }>, id: string): string[] {
  const me = items.find((i) => i.id === id);
  if (!me || !me.open) return [];
  return items.filter((i) => i.id !== id && i.open && norm(i.folder) === norm(me.folder)).map((i) => i.key);
}
