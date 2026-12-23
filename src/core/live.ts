/** A marrow that changes itself (COCKPIT-12): what a build means for the running app. Pure. */

/** What a version folder holds that only a restart can replace; the rest is the window. */
export const CORE_OUTPUT = ['main.js', 'preload.js', 'cockpit-hook.js', 'cockpit-cli.js', 'cockpit.md'];

/** Fingerprints of a version's files, by path relative to its folder. */
export type Prints = Record<string, string>;

/**
 * What going from one build to the other takes. The built files decide, not the edited ones: a
 * type or a comment that main shares with the window doesn't make a restart necessary.
 */
export function swapKind(from: Prints, to: Prints): 'none' | 'window' | 'restart' {
  const changed = [...new Set([...Object.keys(from), ...Object.keys(to)])].filter((f) => !f.endsWith('.map') && from[f] !== to[f]);
  if (changed.length === 0) return 'none';
  return changed.some((f) => CORE_OUTPUT.includes(f) || f.startsWith('icons/')) ? 'restart' : 'window';
}

/** state.json in a marrow's home, shared with src/boot/boot.cjs. */
export interface MarrowState {
  /** The version the next start runs. */
  current: string;
  /** The last one that came up with a window. */
  good: string;
  starting?: { id: string; pid: number } | null;
  /** Versions that didn't come up; not tried again. */
  failed?: string[];
  /** Set by the boot part when it went back: the version it left. */
  fellBack?: string | null;
}

/** Tests that read files instead of importing them, so no import leads to them. */
const ALWAYS = ['test/static.test.ts', 'test/brand.test.ts', 'test/typescale.test.ts'];

/**
 * What vitest runs for a change: the tests its files lead to and those that read the source; all
 * of them takes most of a minute on Electron's Node. A change to how things are built or tested
 * can break any test, so that runs them all.
 */
export function testArgs(changed: string[]): string[] {
  const slow = '--testTimeout=30000';
  if (changed.some((f) => /^(package(-lock)?\.json|build\.mjs|tsconfig\.json|vitest\.config\.\w+)$/.test(f))) return ['run', slow];
  return ['related', '--run', slow, ...new Set([...changed.filter((f) => /\.(ts|cjs|json)$/.test(f) && !f.startsWith('test/e2e/')), ...ALWAYS])];
}

/** Versions that can go: all but the ones in use and the newest few. `ids` newest first. */
export function stale(ids: string[], keep: Array<string | null | undefined>, newest = 3): string[] {
  const used = new Set(['born', ...keep]);
  return ids.filter((id) => !used.has(id)).slice(newest);
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/g;

/** The one line of a failed check that says what is wrong. */
export function firstProblem(out: string): string {
  const lines = out.replace(ANSI, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hit = lines.find((l) => /error TS\d+/.test(l)) ?? lines.find((l) => /\[ERROR\]/.test(l)) ?? lines.find((l) => /^(FAIL|×)\s/.test(l)) ?? lines.find((l) => /error/i.test(l)) ?? lines[0] ?? 'no output';
  return hit.length > 200 ? `${hit.slice(0, 199)}…` : hit;
}

/** A change's line in "This marrow" when nobody wrote one: the files it touched. */
export function changeLine(files: string[]): string {
  const names = [...new Set(files.map((f) => f.split('/').pop()!))];
  const shown = names.slice(0, 3).join(', ');
  return `Changed ${shown}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
}
