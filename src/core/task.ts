/**
 * `task.md`: frontmatter (key, title, phase, repo, branch, base; old items may carry a track) and the log.
 * Edits are made on the text, so everything else in the file (hand-kept notes, comments)
 * stays byte for byte (FLOW-8, "every file readable and fixable by hand").
 */

export interface TaskFront {
  key: string;
  title: string;
  track: string;
  phase: string;
  repo: string;
  branch: string;
  base: string;
  [k: string]: string;
}

export interface LogEntry {
  /** The entry's text without the leading "- ", continuation lines joined with "\n". */
  text: string;
}

export interface Task {
  front: TaskFront;
  log: LogEntry[];
}

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/;

function eol(md: string): string {
  return md.includes('\r\n') ? '\r\n' : '\n';
}

export function parseTask(md: string): Task {
  const m = FRONT.exec(md);
  const front: Record<string, string> = {};
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
      if (kv) front[kv[1]] = unquote(kv[2].trim());
    }
  }
  const body = m ? md.slice(m[0].length) : md;
  const log: LogEntry[] = [];
  let cur: string[] | null = null;
  for (const line of body.split(/\r?\n/)) {
    if (/^- /.test(line)) {
      if (cur) log.push({ text: cur.join('\n') });
      cur = [line.slice(2)];
    } else if (cur && /^\s+\S/.test(line)) {
      cur.push(line.trim());
    } else if (cur) {
      log.push({ text: cur.join('\n') });
      cur = null;
    }
  }
  if (cur) log.push({ text: cur.join('\n') });
  const f = { key: '', title: '', track: '', phase: '', repo: '', branch: '', base: '', ...front } as TaskFront;
  return { front: f, log };
}

function unquote(v: string): string {
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) return v.slice(1, -1);
  return v;
}

function quoteIfNeeded(v: string): string {
  return /^[\s"']|[:#]\s|\s$/.test(v) ? JSON.stringify(v) : v;
}

/** Sets frontmatter keys; other keys and lines keep their place. */
export function setFront(md: string, values: Partial<Record<string, string>>): string {
  const nl = eol(md);
  const m = FRONT.exec(md);
  if (!m) {
    const lines = Object.entries(values).map(([k, v]) => `${k}: ${quoteIfNeeded(v ?? '')}`);
    return `---${nl}${lines.join(nl)}${nl}---${nl}${md}`;
  }
  const lines = m[1].split(/\r?\n/);
  const left = new Map(Object.entries(values));
  const out = lines.map((line) => {
    const kv = /^([A-Za-z0-9_-]+):/.exec(line);
    if (kv && left.has(kv[1])) {
      const v = left.get(kv[1]) ?? '';
      left.delete(kv[1]);
      return `${kv[1]}: ${quoteIfNeeded(v)}`;
    }
    return line;
  });
  for (const [k, v] of left) out.push(`${k}: ${quoteIfNeeded(v ?? '')}`);
  return `---${nl}${out.join(nl)}${nl}---${m[2] || nl}${md.slice(m[0].length)}`;
}

/** Removes frontmatter keys; everything else stays byte for byte. */
export function dropFront(md: string, keys: string[]): string {
  const m = FRONT.exec(md);
  if (!m) return md;
  const nl = eol(md);
  const drop = new Set(keys);
  const lines = m[1].split(/\r?\n/).filter((line) => {
    const kv = /^([A-Za-z0-9_-]+):/.exec(line);
    return !(kv && drop.has(kv[1]));
  });
  return `---${nl}${lines.join(nl)}${nl}---${m[2] || nl}${md.slice(m[0].length)}`;
}

/**
 * Appends a log entry after the last one, so text after the log (like a closing comment)
 * stays where it is. Without any entry yet, a "# Log" section is added at the end.
 */
export function appendLog(md: string, entry: string): string {
  const nl = eol(md);
  const m = FRONT.exec(md);
  const start = m ? m[0].length : 0;
  const lines = md.slice(start).split(/\r?\n/);
  const text = entry
    .split(/\r?\n/)
    .map((l, i) => (i === 0 ? `- ${l}` : `  ${l}`))
    .join(nl);

  let last = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^- /.test(lines[i])) {
      last = i;
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) last = ++i;
    }
  }
  if (last === -1) {
    const body = md.slice(start).replace(/(\r?\n)*$/, '');
    const head = md.slice(0, start);
    return `${head}${body}${body ? nl + nl : ''}# Log${nl}${nl}${text}${nl}`;
  }
  lines.splice(last + 1, 0, text);
  return md.slice(0, start) + lines.join(nl);
}

export function logLine(date: Date, what: string, note?: string): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const n = note?.trim();
  return `${stamp} · ${what}${n ? ` · ${n.replace(/\r?\n/g, ' ')}` : ''}`;
}
