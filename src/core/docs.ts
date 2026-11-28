import { readdir } from 'node:fs/promises';
import path from 'node:path';

export interface DocFile {
  /** Path relative to the opened folder, with forward slashes. */
  rel: string;
  /** Display name: path inside its group, without `.md`. */
  name: string;
}

export interface DocGroup {
  id: string;
  title: string;
  kind: 'ticket' | 'other';
  files: DocFile[];
}

export const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'coverage']);

/** Order of the workflow files inside a ticket folder (spec §5). Others follow alphabetically. */
const WORKFLOW_ORDER = ['ticket', 'task', 'reproduce', 'spec', 'testplan', 'slices', 'validate', 'debrief', 'pr', 'review', 'handoff'];

const TICKET_FILE = /^\.work\/([^/]+)\/(.+\.md)$/i;
const naturally = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

export function isIgnored(rel: string): boolean {
  return rel.split('/').some((part) => IGNORED_DIRS.has(part));
}

export async function findMarkdown(root: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(dir: string, relDir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) await walk(path.join(dir, entry.name), rel);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        found.push(rel);
      }
    }
  }
  await walk(root, '');
  return found.sort(naturally);
}

export function groupDocs(rels: string[]): DocGroup[] {
  const tickets = new Map<string, DocFile[]>();
  const other: DocFile[] = [];
  for (const rel of rels) {
    const m = TICKET_FILE.exec(rel);
    if (m) {
      const files = tickets.get(m[1]) ?? [];
      files.push({ rel, name: m[2].replace(/\.md$/i, '') });
      tickets.set(m[1], files);
    } else {
      other.push({ rel, name: rel.replace(/\.md$/i, '') });
    }
  }

  const rank = (f: DocFile) => {
    const i = WORKFLOW_ORDER.indexOf(f.name.toLowerCase());
    return i === -1 ? WORKFLOW_ORDER.length : i;
  };

  const groups: DocGroup[] = [...tickets.entries()]
    .sort(([a], [b]) => naturally(a, b))
    .map(([key, files]) => ({
      id: `ticket:${key}`,
      title: key,
      kind: 'ticket' as const,
      files: files.sort((a, b) => rank(a) - rank(b) || naturally(a.name, b.name)),
    }));

  if (other.length > 0) {
    groups.push({ id: 'other', title: 'Other docs', kind: 'other', files: other.sort((a, b) => naturally(a.rel, b.rel)) });
  }
  return groups;
}

export async function listDocs(root: string): Promise<DocGroup[]> {
  return groupDocs(await findMarkdown(root));
}
