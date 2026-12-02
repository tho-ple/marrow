/** Find in page: where a query matches in a run of text pieces. Pure; the renderer maps it to the DOM. */

export interface Piece {
  text: string;
  /** A block starts here: a match never runs across it. */
  breakBefore: boolean;
}

export interface Match {
  /** Piece and offset where the match starts and ends. */
  start: [number, number];
  end: [number, number];
}

/** Case doesn't matter; a space in the query matches any run of whitespace (markdown wraps lines). */
export function findMatches(pieces: Piece[], query: string, limit = 2000): { matches: Match[]; more: boolean } {
  if (!query.trim()) return { matches: [], more: false };
  const re = new RegExp(query.split(/\s+/).map((w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('\\s+'), 'giu');
  // One string with a separator between blocks; piece k starts at starts[k].
  let all = '';
  const starts: number[] = [];
  for (const p of pieces) {
    if (p.breakBefore && all) all += '\u0000';
    starts.push(all.length);
    all += p.text;
  }
  const at = (pos: number, isEnd: boolean): [number, number] => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (isEnd ? starts[mid] < pos : starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return [lo, pos - starts[lo]];
  };
  const matches: Match[] = [];
  for (let m = re.exec(all); m; m = re.exec(all)) {
    if (matches.length >= limit) return { matches, more: true };
    matches.push({ start: at(m.index, false), end: at(m.index + m[0].length, true) });
  }
  return { matches, more: false };
}
