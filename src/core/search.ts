import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

/** FIND-1: search inside artifacts and in what was said in sessions. Reads local files only. */

export interface Snippet {
  before: string;
  match: string;
  after: string;
}
export interface Said {
  who: 'me' | 'claude';
  text: string;
}

export const queryWords = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);
const hasAll = (text: string, words: string[]) => {
  const t = text.toLowerCase();
  return words.every((w) => t.includes(w));
};

/** The longest word in its surroundings, on one line. */
export function snippet(text: string, words: string[], around = 60): Snippet {
  const flat = text.replace(/\s+/g, ' ').trim();
  const low = flat.toLowerCase();
  const word = [...words].sort((a, b) => b.length - a.length).find((w) => low.includes(w)) ?? '';
  const i = Math.max(0, low.indexOf(word));
  const from = Math.max(0, i - around);
  const to = Math.min(flat.length, i + word.length + around * 2);
  return { before: (from > 0 ? '…' : '') + flat.slice(from, i), match: flat.slice(i, i + word.length), after: flat.slice(i + word.length, to) + (to < flat.length ? '…' : '') };
}

/** Lines (0-based) with all words; none but all words in the doc: the first line with one of them. */
export function findInDoc(md: string, words: string[], max = 3): Array<{ line: number; snippet: Snippet }> {
  if (!words.length || !hasAll(md, words)) return [];
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const full = lines.flatMap((l, line) => (hasAll(l, words) ? [{ line, snippet: snippet(l, words) }] : []));
  if (full.length) return full.slice(0, max);
  const line = lines.findIndex((l) => words.some((w) => l.toLowerCase().includes(w)));
  return line < 0 ? [] : [{ line, snippet: snippet(lines[line], words) }];
}

/** What I or Claude said in a transcript line; tool calls and results, reminders and subagents are not. */
export function saidIn(line: string): Said | null {
  let m: any;
  try {
    m = JSON.parse(line);
  } catch {
    return null;
  }
  if ((m?.type !== 'user' && m?.type !== 'assistant') || m.isMeta || m.isSidechain || m.isCompactSummary) return null;
  const c = m.message?.content;
  const text = (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n') : '')
    .replace(/<(system-reminder|local-command-[a-z]+|command-[a-z]+)>[\s\S]*?<\/\1>/g, '')
    .trim();
  return text ? { who: m.type === 'user' ? 'me' : 'claude', text: text.slice(0, 20_000) } : null;
}

interface Read {
  offset: number;
  said: Said[];
}

/** Transcripts by session id, read once and then only what was added (they only grow). */
export class Transcripts {
  private files = new Map<string, string>();
  private read = new Map<string, Read>();
  constructor(private root: string) {}

  /** Where each session's transcript is: <root>/<project>/<id>.jsonl. */
  async locate(): Promise<void> {
    for (const d of await readdir(this.root, { withFileTypes: true }).catch(() => [])) {
      if (!d.isDirectory()) continue;
      for (const n of await readdir(path.join(this.root, d.name)).catch(() => [] as string[])) if (n.endsWith('.jsonl')) this.files.set(n.slice(0, -6), path.join(this.root, d.name, n));
    }
  }

  async said(id: string, go: () => boolean = () => true): Promise<Said[]> {
    const file = this.files.get(id);
    const size = file ? ((await stat(file).catch(() => null))?.size ?? 0) : 0;
    if (!file || !size) return [];
    let r = this.read.get(id);
    if (!r || size < r.offset) this.read.set(id, (r = { offset: 0, said: [] }));
    if (size === r.offset) return r.said;
    const fh = await open(file, 'r').catch(() => null);
    if (!fh) return r.said;
    try {
      const buf = Buffer.alloc(1 << 20);
      let rest: Buffer[] = [];
      let restLen = 0;
      let at = r.offset;
      while (at < size && go()) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, at);
        if (!bytesRead) break;
        let from = 0;
        for (let nl = buf.indexOf(10, 0); nl >= 0 && nl < bytesRead; nl = buf.indexOf(10, from)) {
          const len = restLen + nl - from;
          // A line this long is a tool's output or a picture, not something said.
          if (len < 400_000) {
            const s = saidIn(Buffer.concat([...rest, buf.subarray(from, nl)]).toString('utf8'));
            if (s) r.said.push(s);
          }
          rest = [];
          restLen = 0;
          from = nl + 1;
          r.offset = at + from;
        }
        if (restLen < 400_000) rest.push(Buffer.from(buf.subarray(from, bytesRead)));
        restLen += bytesRead - from;
        at += bytesRead;
      }
    } finally {
      await fh.close();
    }
    return r.said;
  }
}

export function findInChat(said: Said[], words: string[], max = 5): Array<{ who: Said['who']; snippet: Snippet }> {
  const out: Array<{ who: Said['who']; snippet: Snippet }> = [];
  for (let i = said.length - 1; i >= 0 && out.length < max; i--) if (words.length && hasAll(said[i].text, words)) out.push({ who: said[i].who, snippet: snippet(said[i].text, words, 80) });
  return out;
}
