import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseUsageLine, type UsageEntry } from './usage';

interface FileState {
  /** Bytes read so far. Transcripts only grow, so the next scan starts here. */
  offset: number;
  entries: UsageEntry[];
}

/**
 * Reads usage from the transcripts under `projectsDir`, only from files changed within `maxAgeMs`,
 * and on later scans only the bytes added since. Nothing leaves the machine.
 */
export class UsageScanner {
  private files = new Map<string, FileState>();
  private running: Promise<UsageEntry[]> | null = null;

  constructor(
    private projectsDir: string,
    private maxAgeMs = 8 * 24 * 3600_000,
  ) {}

  scan(nowMs = Date.now()): Promise<UsageEntry[]> {
    // One scan at a time; callers during a scan share its result.
    this.running ??= this.run(nowMs).finally(() => (this.running = null));
    return this.running;
  }

  private async run(nowMs: number): Promise<UsageEntry[]> {
    const found = await this.list(nowMs);
    for (const f of this.files.keys()) if (!found.has(f)) this.files.delete(f);
    for (const [file, size] of found) {
      let st = this.files.get(file);
      if (!st || size < st.offset) {
        st = { offset: 0, entries: [] };
        this.files.set(file, st);
      }
      if (size > st.offset) await this.readMore(file, st, size);
      // Give the event loop room between files: the first scan reads tens of MB.
      await new Promise((r) => setImmediate(r));
    }
    return [...this.files.values()].flatMap((s) => s.entries);
  }

  private async list(nowMs: number): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const walk = async (dir: string, depth: number): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && depth < 3) await walk(p, depth + 1);
        else if (e.isFile() && e.name.endsWith('.jsonl')) {
          const s = await stat(p).catch(() => null);
          if (s && nowMs - s.mtimeMs <= this.maxAgeMs) out.set(p, s.size);
        }
      }
    };
    await walk(this.projectsDir, 0);
    return out;
  }

  private async readMore(file: string, st: FileState, size: number): Promise<void> {
    const fh = await open(file, 'r').catch(() => null);
    if (!fh) return;
    try {
      const buf = Buffer.alloc(size - st.offset);
      const { bytesRead } = await fh.read(buf, 0, buf.length, st.offset);
      // Stop at the last newline: an unfinished line (or a split character) waits for the next read.
      const end = buf.lastIndexOf(0x0a, bytesRead - 1) + 1;
      const text = buf.subarray(0, end).toString('utf8');
      st.offset += end;
      for (const line of text.split('\n')) {
        const e = parseUsageLine(line);
        if (e) st.entries.push(e);
      }
    } finally {
      await fh.close();
    }
  }
}
