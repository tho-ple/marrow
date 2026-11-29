/**
 * Read-only adapter for GitHub spec-kit projects (https://github.com/github/spec-kit, MIT).
 * A spec-kit repo has `.specify/` and one folder per feature in `specs/<NNN>-<short-name>/`
 * (or `<YYYYMMDD-HHMMSS>-<short-name>/`). We only read the files the agent writes there and
 * turn them into the same strip as a Marrow work item. We never run the `specify` CLI and
 * never write into these folders.
 *
 * Formats follow spec-kit's templates (templates/*.md, scripts/bash/create-new-feature.sh).
 */
import { parseChecks, type StripStep } from './steps';

export const SPECKIT_MARKER = '.specify';
export const SPECKIT_DIR = 'specs';
export const CONSTITUTION = '.specify/memory/constitution.md';

// ---------- feature folders ----------

export interface Feature {
  /** Folder name, also spec-kit's branch name: "001-user-auth". Used as the item key. */
  key: string;
  /** "001" or "20261129-101500". */
  prefix: string;
  /** Sort order: the number, or the timestamp as a number. */
  order: number;
  /** "user auth", for a title until spec.md gives one. */
  name: string;
}

const FEATURE_DIR = /^(\d{8}-\d{6}|\d{3,})-(.+)$/;

/** Feature folders among the names in `specs/`, oldest first. Anything else is ignored. */
export function parseFeatures(dirNames: string[]): Feature[] {
  const out: Feature[] = [];
  for (const key of dirNames) {
    const m = FEATURE_DIR.exec(key);
    if (!m) continue;
    out.push({ key, prefix: m[1], order: Number(m[1].replace('-', '')), name: m[2].replace(/-/g, ' ') });
  }
  return out.sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
}

/** The feature whose folder name is the branch name (spec-kit names both the same). */
export function featureForBranch(branch: string | null, features: Feature[]): Feature | null {
  if (!branch) return null;
  const b = branch.replace(/^refs\/heads\//, '').split('/').pop() ?? branch;
  return features.find((f) => f.key === b) ?? null;
}

// ---------- spec.md / plan.md headers ----------

export interface DocMeta {
  /** "User auth" from "# Feature Specification: User auth"; null for a template placeholder. */
  title: string | null;
  /** "**Status**: Draft" in spec.md. */
  status: string | null;
  created: string | null;
}

const field = (md: string, name: string) => new RegExp(`^\\*\\*${name}\\*\\*:\\s*(.+?)\\s*$`, 'mi').exec(md)?.[1] ?? null;
const placeholder = (s: string) => /^\[.*\]$/.test(s.trim());

export function parseDocMeta(md: string): DocMeta {
  const h = /^#\s+(?:Feature Specification|Implementation Plan|Tasks)\s*:\s*(.+?)\s*$/im.exec(md)?.[1] ?? null;
  const status = field(md, 'Status');
  const created = field(md, 'Created');
  return {
    title: h && !placeholder(h) ? h : null,
    status: status && !placeholder(status) ? status : null,
    created: created && !placeholder(created) ? created : null,
  };
}

// ---------- tasks.md ----------

export interface SkTask {
  /** "T001"; null when the line has no ID. */
  id: string | null;
  text: string;
  done: boolean;
  /** Marked [P]: can run in parallel. */
  parallel: boolean;
  /** "US1" from [US1]. */
  story: string | null;
  /** The "## Phase …" heading it sits under, without "## ". */
  phase: string | null;
  /** 0-based line in tasks.md. */
  line: number;
}

const TASK = /^\s*[-*]\s+\[([ xX])\]\s+(?:(T\d+)\s+)?((?:\[[^\]]+\]\s*)*)(.*)$/;
const PHASE = /^##\s+(Phase\b.*?)\s*$/i;

export function parseTasks(md: string): SkTask[] {
  const out: SkTask[] = [];
  let phase: string | null = null;
  md.replace(/\r\n/g, '\n')
    .split('\n')
    .forEach((l, line) => {
      const p = PHASE.exec(l);
      if (p) return void (phase = p[1]);
      if (/^##\s/.test(l)) return void (phase = l.replace(/^##\s+/, '').trim());
      const m = TASK.exec(l);
      if (!m || !m[4].trim()) return;
      const marks = [...m[3].matchAll(/\[([^\]]+)\]/g)].map((x) => x[1].trim());
      out.push({
        id: m[2] ?? null,
        text: m[4].trim(),
        done: m[1] !== ' ',
        parallel: marks.some((x) => x.toUpperCase() === 'P'),
        story: marks.find((x) => /^US\d+$/i.test(x))?.toUpperCase() ?? null,
        phase,
        line,
      });
    });
  return out;
}

export interface TaskProgress {
  done: number;
  total: number;
  /** The first phase with open tasks; null when all are done. */
  current: string | null;
}

export function taskProgress(tasks: SkTask[]): TaskProgress {
  const open = tasks.find((t) => !t.done);
  return { done: tasks.filter((t) => t.done).length, total: tasks.length, current: open ? open.phase : null };
}

// ---------- the strip ----------

/** Files in spec-kit's order of work; anything else follows, oldest first. */
const ORDER = ['spec.md', 'plan.md', 'research.md', 'data-model.md', 'quickstart.md', 'tasks.md'];

export interface FeatureDoc {
  /** Path inside the feature folder: "plan.md", "contracts/api.md", "checklists/ux.md". */
  rel: string;
  md: string;
  changed: boolean;
}

/**
 * The strip for a spec-kit feature, in the shape Marrow already draws. `docs` are the
 * feature folder's md files, oldest first. The spec waits for me while its Status is Draft;
 * tasks.md shows "done/total"; each checklist shows its ticked items. `working` marks the
 * newest step as "now".
 */
export function featureStrip(o: { docs: FeatureDoc[]; working: boolean }): StripStep[] {
  const top = (rel: string) => !rel.includes('/');
  const rank = (rel: string) => {
    const i = ORDER.indexOf(rel.toLowerCase());
    return i < 0 ? ORDER.length : i;
  };
  const main = o.docs.filter((d) => top(d.rel) && /\.md$/i.test(d.rel));
  const sorted = main.map((d, i) => ({ d, i })).sort((a, b) => rank(a.d.rel) - rank(b.d.rel) || a.i - b.i).map((x) => x.d);
  const lists = o.docs.filter((d) => /^checklists\/[^/]+\.md$/i.test(d.rel));

  const out: StripStep[] = [];
  const spec = sorted.find((d) => d.rel.toLowerCase() === 'spec.md');
  const draft = spec ? /^draft$/i.test(parseDocMeta(spec.md).status ?? '') : false;
  if (!spec) out.push({ kind: 'spec', id: 'spec', label: 'spec', state: o.working ? 'now' : 'todo', rel: null, changed: false, note: null, run: null });

  for (const d of sorted) {
    const label = d.rel.replace(/\.md$/i, '');
    if (d === spec) {
      const status = parseDocMeta(d.md).status;
      out.push({ kind: 'spec', id: 'spec', label: 'spec', state: draft ? 'wait' : 'done', rel: d.rel, changed: d.changed, note: status ? status.toLowerCase() : null, run: null });
    } else if (d.rel.toLowerCase() === 'tasks.md') {
      const p = taskProgress(parseTasks(d.md));
      const state = p.total && p.done === p.total ? 'done' : o.working ? 'now' : 'todo';
      out.push({ kind: 'doc', id: d.rel, label, state, rel: d.rel, changed: d.changed, note: p.total ? `${p.done}/${p.total}` : null, run: null });
    } else {
      out.push({ kind: 'doc', id: d.rel, label, state: 'done', rel: d.rel, changed: d.changed, note: null, run: null });
    }
  }
  // Without tasks.md, the newest doc is what the agent is on while it works.
  if (o.working && !draft && !sorted.some((d) => d.rel.toLowerCase() === 'tasks.md')) {
    const last = out[out.length - 1];
    if (last && last.kind === 'doc') last.state = 'now';
  }
  for (const l of lists) {
    const c = parseChecks(l.md);
    if (!c.length) continue;
    const n = c.filter((x) => x.done).length;
    const name = l.rel.replace(/^checklists\//i, '').replace(/\.md$/i, '');
    out.push({ kind: 'checks', id: l.rel, label: `${name} checklist`, state: n === c.length ? 'done' : 'todo', rel: l.rel, changed: l.changed, note: `${n}/${c.length}`, run: null });
  }
  return out;
}

/** Title for the board: spec.md's heading, else the folder's short name. */
export function featureTitle(f: Feature, specMd: string | null): string {
  const t = specMd ? parseDocMeta(specMd).title : null;
  return t ?? f.name.charAt(0).toUpperCase() + f.name.slice(1);
}
