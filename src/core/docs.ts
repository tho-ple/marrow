/** Folders whose changes never count as doc or code changes (the tree watcher skips them). */
export const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'coverage']);

export function isIgnored(rel: string): boolean {
  return rel.split('/').some((part) => IGNORED_DIRS.has(part));
}
