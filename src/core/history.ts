import { createHash } from 'node:crypto';
import path from 'node:path';
import type { FsAdapter } from './store';

/**
 * HIST-1: every version of an artifact Marrow has seen, kept in the data folder. `.work/` is
 * usually out of git, so without this a spec an agent overwrites is gone. Local only, like Rider's
 * Local History.
 */

export interface Version {
  /** Also the file name: when it was seen, sortable. */
  id: string;
  /** ISO time. */
  at: string;
}

const MAX_BYTES = 2_000_000;
const HOUR = 3_600_000;
const ID = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/;

const idOf = (d: Date) => d.toISOString().replace(/[-:.]/g, '');
export function timeOf(id: string): string | null {
  const m = ID.exec(id);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${m[7]}Z` : null;
}

/**
 * Which versions may go (`ids` oldest first): the newest 40 stay, before that the last of each hour
 * for a week, then the last of each day, at most 300. So a burst of small edits never pushes out
 * last week's spec.
 */
export function prunable(ids: string[], now: number): string[] {
  const recent = new Set(ids.slice(-40));
  const lastOf = new Map<string, string>();
  for (const id of ids) {
    const at = timeOf(id);
    if (!at) continue;
    const old = now - Date.parse(at) > 7 * 24 * HOUR;
    lastOf.set(at.slice(0, old ? 10 : 13), id);
  }
  const spared = new Set(lastOf.values());
  const kept = ids.filter((id) => recent.has(id) || spared.has(id)).slice(-300);
  const keep = new Set(kept);
  return ids.filter((id) => !keep.has(id));
}

export class History {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private fs: FsAdapter,
    private root: string,
    private now: () => Date = () => new Date(),
  ) {}

  private itemDir(item: string): string {
    return path.join(this.root, createHash('sha256').update(item.toLowerCase()).digest('hex').slice(0, 24));
  }
  private docDir(item: string, rel: string): string {
    return path.join(this.itemDir(item), encodeURIComponent(rel).replace(/\*/g, '%2A'));
  }

  private async ids(dir: string): Promise<string[]> {
    return (await this.fs.readdir(dir)).filter((n) => n.endsWith('.md') && ID.test(n.slice(0, -3))).map((n) => n.slice(0, -3)).sort();
  }

  /** Keeps this content unless it is what was kept last. One at a time, so ids never collide. */
  record(item: string, rel: string, content: string): Promise<void> {
    const run = async () => {
      // An empty file is a write half done, and nothing anyone wants back.
      if (!content.trim() || Buffer.byteLength(content) > MAX_BYTES) return;
      const dir = this.docDir(item, rel);
      const ids = await this.ids(dir);
      const last = ids[ids.length - 1];
      if (last && (await this.fs.readFile(path.join(dir, `${last}.md`))) === content) return;
      let t = this.now();
      while (last && idOf(t) <= last) t = new Date(Math.max(t.getTime(), Date.parse(timeOf(last)!)) + 1);
      await this.fs.writeFile(path.join(dir, `${idOf(t)}.md`), content);
      ids.push(idOf(t));
      for (const id of prunable(ids, t.getTime())) await this.fs.remove(path.join(dir, `${id}.md`));
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }

  /** Newest first. */
  async versions(item: string, rel: string): Promise<Version[]> {
    return (await this.ids(this.docDir(item, rel))).reverse().map((id) => ({ id, at: timeOf(id)! }));
  }

  async read(item: string, rel: string, id: string): Promise<string | null> {
    return ID.test(id) ? this.fs.readFile(path.join(this.docDir(item, rel), `${id}.md`)) : null;
  }

  /** The docs this item has versions of. */
  async docs(item: string): Promise<string[]> {
    const out: string[] = [];
    for (const n of await this.fs.readdir(this.itemDir(item))) {
      try {
        out.push(decodeURIComponent(n));
      } catch {
        /* not ours */
      }
    }
    return out.sort();
  }
}
