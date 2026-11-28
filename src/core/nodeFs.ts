import { watch } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FsAdapter } from './store';

/** The real file system. Writes go through a temp file + rename, so readers never see half a file. */
export const nodeFs: FsAdapter = {
  async readFile(p) {
    try {
      return await readFile(p, 'utf8');
    } catch {
      return null;
    }
  },
  async readdir(p) {
    try {
      return await readdir(p);
    } catch {
      return [];
    }
  },
  async writeFile(p, data) {
    await mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(tmp, data, 'utf8');
    // Windows can refuse a rename while another process reads the target; retry briefly.
    for (let i = 0; ; i++) {
      try {
        await rename(tmp, p);
        return;
      } catch (e) {
        if (i >= 5) {
          await rm(tmp, { force: true });
          throw e;
        }
        await new Promise((r) => setTimeout(r, 20 * (i + 1)));
      }
    }
  },
  async remove(p) {
    await rm(p, { force: true });
  },
  async mkdir(p) {
    await mkdir(p, { recursive: true });
  },
  watch(p, cb) {
    let w: ReturnType<typeof watch> | null = null;
    try {
      w = watch(p, (_e, f) => {
        const name = f ? f.toString() : null;
        if (name && name.endsWith('.tmp')) return;
        cb(name);
      });
      w.on('error', () => {});
    } catch {
      // A folder that doesn't exist (yet) can't be watched; nothing to report.
    }
    return () => w?.close();
  },
};
