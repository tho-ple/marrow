/** Unified diff → files and lines, for the live diff view (WS-2). */

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'hunk';
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

export interface DiffFile {
  path: string;
  oldPath: string | null;
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked';
  binary: boolean;
  lines: DiffLine[];
}

export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  let oldNo = 0;
  let newNo = 0;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const head = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
    if (head) {
      cur = { path: head[2], oldPath: head[1] !== head[2] ? head[1] : null, status: head[1] !== head[2] ? 'renamed' : 'modified', binary: false, lines: [] };
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('new file mode')) cur.status = 'added';
    else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
    else if (line.startsWith('Binary files')) cur.binary = true;
    else if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
      if (m) {
        oldNo = Number(m[1]);
        newNo = Number(m[2]);
        cur.lines.push({ kind: 'hunk', text: line, oldNo: null, newNo: null });
      }
    } else if (cur.lines.length > 0) {
      if (line.startsWith('+') && !line.startsWith('+++')) cur.lines.push({ kind: 'add', text: line.slice(1), oldNo: null, newNo: newNo++ });
      else if (line.startsWith('-') && !line.startsWith('---')) cur.lines.push({ kind: 'del', text: line.slice(1), oldNo: oldNo++, newNo: null });
      else if (line.startsWith(' ')) cur.lines.push({ kind: 'ctx', text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return files;
}

/** An untracked file shown as all-added. */
export function untrackedFile(path: string, content: string | null): DiffFile {
  if (content === null) return { path, oldPath: null, status: 'untracked', binary: true, lines: [] };
  const lines = content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  return {
    path,
    oldPath: null,
    status: 'untracked',
    binary: false,
    lines: [{ kind: 'hunk', text: `@@ new file, ${lines.length} lines @@`, oldNo: null, newNo: null }, ...lines.map((t, i) => ({ kind: 'add' as const, text: t, oldNo: null, newNo: i + 1 }))],
  };
}

/** Side by side: pairs of (old, new) rows; deletions and additions in a run are lined up. */
export function sideBySide(lines: DiffLine[]): Array<[DiffLine | null, DiffLine | null]> {
  const rows: Array<[DiffLine | null, DiffLine | null]> = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = () => {
    const n = Math.max(dels.length, adds.length);
    for (let i = 0; i < n; i++) rows.push([dels[i] ?? null, adds[i] ?? null]);
    dels = [];
    adds = [];
  };
  for (const l of lines) {
    if (l.kind === 'del') dels.push(l);
    else if (l.kind === 'add') adds.push(l);
    else {
      flush();
      rows.push([l, l]);
    }
  }
  flush();
  return rows;
}

/** What the diff covers, in words: the base is the work item's, `ahead` its commits not on the base. */
export function diffScope(base: string, ahead: number, scope: 'next' | 'branch' = 'branch'): { title: string; detail: string } {
  if (scope === 'next') {
    const done = ahead > 0 ? ` · ${ahead} commit${ahead === 1 ? '' : 's'} on the branch already` : '';
    return { title: 'Next commit', detail: `what isn't committed yet, against the last commit${done}` };
  }
  if (ahead <= 0) return { title: 'Uncommitted changes', detail: `working tree vs the last commit on ${base} · committed work isn't shown` };
  return { title: `Branch vs ${base}`, detail: `${ahead} commit${ahead === 1 ? '' : 's'} not on ${base}, plus uncommitted changes` };
}
