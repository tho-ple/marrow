import { watch } from 'node:fs';
import path from 'node:path';
import { isIgnored } from './docs';

/**
 * Watches a folder tree and reports changed paths (relative, forward slashes) in batches,
 * so a burst of writes to one file arrives as one change. Returns a stop function.
 */
export function watchTree(root: string, onChange: (rels: string[]) => void, debounceMs = 150): () => void {
  const pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;

  const flush = () => {
    timer = undefined;
    const rels = [...pending];
    pending.clear();
    if (rels.length > 0) onChange(rels);
  };

  const watcher = watch(root, { recursive: true }, (_event, filename) => {
    if (!filename) return;
    const rel = filename.toString().split(path.sep).join('/');
    if (isIgnored(rel)) return;
    pending.add(rel);
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  });
  // A watched folder that disappears must not crash the app.
  watcher.on('error', () => {});

  return () => {
    if (timer) clearTimeout(timer);
    watcher.close();
  };
}
