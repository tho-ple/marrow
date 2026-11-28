/** Logic of the docs pane next to the session: auto-open (WS-6), changed since read (WS-7). */

export const QUIET_MS = 30_000;

export type AutoOpen = 'show' | 'mark' | 'ignore';

/**
 * A doc was created or changed. `rel` is relative to the repo, with forward slashes.
 * `paneKey` is the work item the pane shows; `lastInteraction` is when I last scrolled or
 * clicked in the pane (ms), so the pane doesn't jump while I read.
 */
export function autoOpen(rel: string, paneKey: string | null, lastInteraction: number | null, now: number): AutoOpen {
  const m = /^\.work\/([^/]+)\/[^/]+\.md$/i.exec(rel);
  if (!m) return 'ignore';
  if (!paneKey || m[1] !== paneKey) return 'mark';
  if (lastInteraction !== null && now - lastInteraction < QUIET_MS) return 'mark';
  return 'show';
}

/** Lines of `next` that are new or changed compared to `prev` (0-based), via a line LCS. */
export function changedLines(prev: string, next: string): Set<number> {
  const a = prev.replace(/\r\n/g, '\n').split('\n');
  const b = next.replace(/\r\n/g, '\n').split('\n');
  // Trim the common head and tail first: most edits are small.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const A = a.slice(head, a.length - tail);
  const B = b.slice(head, b.length - tail);
  const out = new Set<number>();
  if (B.length === 0) return out;
  if (A.length === 0 || A.length * B.length > 4_000_000) {
    for (let j = 0; j < B.length; j++) if (B[j].trim()) out.add(head + j);
    return out;
  }
  const n = A.length;
  const m = B.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (j < m) {
    if (i < n && A[i] === B[j]) {
      i++;
      j++;
    } else if (i < n && dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      if (B[j].trim()) out.add(head + j); // a moved blank line isn't a change
      j++;
    }
  }
  return out;
}

/** Which rendered blocks (each with its source line range) contain a changed line. */
export function changedBlocks(blocks: Array<[number, number]>, changed: Set<number>): number[] {
  const hits: number[] = [];
  blocks.forEach(([start, end], idx) => {
    for (let l = start; l < end; l++) {
      if (changed.has(l)) {
        hits.push(idx);
        return;
      }
    }
  });
  return hits;
}

/** Read state: doc path → content I last had open. */
export type ReadState = Record<string, string>;

export const isChangedSinceRead = (state: ReadState, file: string, content: string) => state[file] !== content;

/**
 * While the spec is being written the pane shows spec.md and nothing else; once the spec
 * phase is done it shows the overview (and the diff), and docs open from there.
 */
export const isSpecPhase = (phase: string | null | undefined) => (phase ?? '').trim().toLowerCase() === 'spec';

export const isSpecDoc = (rel: string) => /(^|\/)spec\.md$/i.test(rel);

/**
 * Length budget for the docs an agent writes and later re-reads (COCKPIT-3): every extra
 * line of spec.md or testplan.md is paid again in each later phase and session.
 * Tokens are approximated as characters / 4, which is close enough for a warning.
 */
export const DOC_BUDGETS: Record<string, number> = { 'spec.md': 2500, 'testplan.md': 2000 };

export interface DocSize {
  lines: number;
  tokens: number;
  /** Token budget for this doc, or null when it has none. */
  budget: number | null;
  over: boolean;
}

export const approxTokens = (text: string) => Math.ceil(text.replace(/\r\n/g, '\n').length / 4);

export function docSize(rel: string, text: string): DocSize {
  const src = text.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  const lines = src ? src.split('\n').length : 0;
  const tokens = approxTokens(src);
  const name = (rel.split('/').pop() ?? '').toLowerCase();
  const budget = DOC_BUDGETS[name] ?? null;
  return { lines, tokens, budget, over: budget !== null && tokens > budget };
}
