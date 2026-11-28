import type { Trace } from './why';

/**
 * Code references in docs, like `src/core/hookFile.ts › installHook`, `main.ts › guardNetwork`,
 * `test/e2e/board.spec.ts › an archived card leaves the board` or `src/x.ts:42`. They become
 * one-click links to the editor, and they tie the live diff to the docs that talk about a file.
 */

export interface CodeRef {
  /** Offsets in the text the ref was found in (end exclusive). */
  start: number;
  end: number;
  /** As written, forward slashes. */
  path: string;
  /** Function, class or test name after "›", if any. */
  symbol: string | null;
  line: number | null;
}

const EXT = 'ts|tsx|mts|cts|js|jsx|mjs|cjs|cs|csproj|fs|vb|razor|cshtml|xaml|axaml|sln|props|targets|json|ya?ml|toml|css|scss|less|html|vue|svelte|py|go|rs|java|kt|kts|swift|rb|php|sql|sh|ps1|psm1|bat|cmd|c|h|cpp|hpp|proto|graphql|feature';
// A path: optional folders, a file name with a known extension. No URLs, no backslash paths.
const PATH = String.raw`(?<![\w/.:%\\-])((?:[\w.-]+/)*[\w-][\w.-]*\.(?:${EXT}))(?![\w/-])`;
const REF = new RegExp(`${PATH}(?::(\\d+))?(?:\\s*›\\s*([^\\n›]+))?`, 'g');

/** Where a "›" name stops: the end, or a separator between several names. */
function cutSymbol(s: string): string {
  let out = s;
  for (const sep of ['  ', ' / ', ' + ', ' (not in plan', ', `', '`']) {
    const i = out.indexOf(sep);
    if (i > 0) out = out.slice(0, i);
  }
  return out.replace(/[\s,;.]+$/, '').trim();
}

export function findCodeRefs(text: string): CodeRef[] {
  const out: CodeRef[] = [];
  REF.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REF.exec(text))) {
    const path = m[1];
    // "e.g." and versions are not files.
    if (/^\d+(\.\d+)+$/.test(path.replace(/\.[a-z]+$/, ''))) continue;
    let end = m.index + m[0].length;
    let symbol: string | null = null;
    if (m[3] !== undefined) {
      const sym = cutSymbol(m[3]);
      if (sym) {
        symbol = sym;
        end = m.index + m[0].indexOf(m[3]) + m[3].indexOf(sym) + sym.length;
      } else {
        end = m.index + m[1].length + (m[2] ? m[2].length + 1 : 0);
      }
    }
    out.push({ start: m.index, end, path, symbol, line: m[2] ? Number(m[2]) : null });
    REF.lastIndex = end;
  }
  return out;
}

/**
 * Which repo file a written path means. A path with folders must match the end of a file's
 * path; a bare file name only counts when exactly one file has that name.
 */
export function resolvePath(written: string, files: string[]): string | null {
  const w = written.replace(/^\.\//, '').toLowerCase();
  const lower = files.map((f) => f.toLowerCase());
  const exact = lower.indexOf(w);
  if (exact !== -1) return files[exact];
  const hits = files.filter((_, i) => lower[i].endsWith(`/${w}`));
  return hits.length === 1 ? hits[0] : null;
}

/** 1-based line of a symbol or test name in a file: its definition if it has one, else the first mention. */
export function findSymbolLine(content: string, symbol: string): number | null {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  // A name with "…" is shortened: the longest written piece is the one to look for.
  const pieces = symbol
    .split(/…|\.\.\./)
    .map((p) => p.trim().replace(/^["'`]|["'`]$/g, ''))
    .filter((p) => p.length >= 3)
    .sort((a, b) => b.length - a.length);
  for (const piece of pieces) {
    const word = /^[\w$]+$/.test(piece);
    let first: number | null = null;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l.includes(piece)) continue;
      if (word) {
        const def = new RegExp(String.raw`(function\*?\s+|class\s+|interface\s+|type\s+|const\s+|let\s+|var\s+|def\s+|fn\s+|func\s+|^\s*(public|private|protected|internal|static|async|export|override|\s)*[\w<>\[\],.?]*\s*)${piece.replace(/\$/g, '\\$')}\s*[(<=:{]`);
        if (!new RegExp(String.raw`\b${piece.replace(/\$/g, '\\$')}\b`).test(l)) continue;
        if (def.test(l)) return i + 1;
      } else if (/\b(it|test|describe|Scenario|Fact|Theory)\b|\[(Test|Fact)/.test(l) || /['"`]/.test(l)) {
        return i + 1;
      }
      first ??= i + 1;
    }
    if (first !== null) return first;
  }
  return null;
}

// ---------- docs ↔ diff ----------

export interface Mention {
  /** Doc path relative to the repo. */
  doc: string;
  /** Nearest heading above, or null. */
  section: string | null;
  /** The list item, paragraph or code line that names the file, shortened. */
  text: string;
  /** 0-based line in the doc, for jumping there. */
  line: number;
  /** Requirement and test IDs in that text (SES-4, T08). */
  ids: string[];
  /** Set when the doc names a test that covers this file, not the file itself. */
  via?: string;
  /** Requirements behind the test IDs (filled from the test plan). */
  reqs?: Array<{ id: string; text: string }>;
}

const IDS = /\b([A-Z]{2,}-\d+|[TM]\d{2,})\b/g;

interface Chunk {
  text: string;
  line: number;
  section: string | null;
}

/** Splits a doc into the pieces a mention can be: list items, paragraphs, lines of code blocks. */
export function chunks(md: string): Chunk[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: Chunk[] = [];
  let section: string | null = null;
  let fence = false;
  let cur: Chunk | null = null;
  let lastId: string | null = null;
  const flush = () => {
    if (cur && cur.text.trim()) out.push(cur);
    cur = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(```|~~~)/.test(l)) {
      flush();
      fence = !fence;
      lastId = null;
      continue;
    }
    if (fence) {
      // In a code block every line stands alone; an indented line continues the ID above it.
      const id = /^([A-Z]{1,}[\w-]*\d)\b/.exec(l)?.[1] ?? null;
      if (id) lastId = id;
      const text = !id && lastId && /^\s+\S/.test(l) ? `${lastId} ${l.trim()}` : l.trim();
      if (text) out.push({ text, line: i, section });
      continue;
    }
    const hd = /^#{1,6}\s+(.*)$/.exec(l);
    if (hd) {
      flush();
      section = hd[1].replace(/[*_`]/g, '').trim();
      continue;
    }
    const sum = /<summary>(.*?)<\/summary>/i.exec(l);
    if (sum) {
      flush();
      section = sum[1].replace(/<[^>]+>/g, '').trim() || section;
      continue;
    }
    if (!l.trim() || /^\s*<\/?details/i.test(l)) {
      flush();
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      flush();
      cur = { text: l.replace(/^\s*([-*+]|\d+[.)])\s+/, ''), line: i, section };
      continue;
    }
    if (cur) cur.text += ` ${l.trim()}`;
    else cur = { text: l.trim(), line: i, section };
  }
  flush();
  return out;
}

const short = (s: string, n = 260) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * For each changed file, where the docs talk about it. `files` are all repo files, so short
 * names like `main.ts` resolve; `changed` are the diff's paths.
 */
export function diffMentions(docs: Array<{ rel: string; md: string }>, files: string[], changed: string[]): Map<string, Mention[]> {
  const want = new Set(changed.map((c) => c.toLowerCase()));
  const out = new Map<string, Mention[]>();
  const cache = new Map<string, string | null>();
  for (const doc of docs) {
    for (const c of chunks(doc.md)) {
      const seen = new Set<string>();
      for (const ref of findCodeRefs(c.text)) {
        let file = cache.get(ref.path);
        if (file === undefined) {
          file = resolvePath(ref.path, files);
          cache.set(ref.path, file);
        }
        if (!file || !want.has(file.toLowerCase()) || seen.has(file)) continue;
        seen.add(file);
        const key = changed.find((x) => x.toLowerCase() === file!.toLowerCase())!;
        const list = out.get(key) ?? [];
        list.push({ doc: doc.rel, section: c.section, text: short(c.text.replace(/\*\*/g, '')), line: c.line, ids: [...new Set([...c.text.matchAll(IDS)].map((x) => x[1]))] });
        out.set(key, list);
      }
    }
  }
  return out;
}

// ---------- implementation files, through the tests that cover them ----------

const TEST_NAME = /(\.(test|spec)|[._-]?Tests?|Should|Specs?)$/;
const isTestFile = (rel: string) => TEST_NAME.test(rel.replace(/^.*\//, '').replace(/\.[^.]+$/, '')) || /(^|\/)(tests?|__tests__|e2e|specs?)\//i.test(rel);

/** Files a test file imports (relative JS/TS imports), resolved against the repo files. */
export function importsOf(rel: string, content: string, files: string[]): string[] {
  const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  const set = new Set(files.map((f) => f.toLowerCase()));
  const byLower = new Map(files.map((f) => [f.toLowerCase(), f]));
  const out: string[] = [];
  for (const m of content.matchAll(/(?:from\s+|import\s*\(\s*|require\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const parts = dir ? dir.split('/') : [];
    for (const seg of m[1].split('/')) {
      if (seg === '..') parts.pop();
      else if (seg !== '.') parts.push(seg);
    }
    const base = parts.join('/').replace(/\.(js|mjs|cjs)$/, '');
    for (const cand of [base, `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${base}.js`, `${base}.mjs`, `${base}/index.ts`, `${base}/index.js`]) {
      if (set.has(cand.toLowerCase())) {
        out.push(byLower.get(cand.toLowerCase())!);
        break;
      }
    }
  }
  return [...new Set(out)];
}

/** The file a test is named after: board.test.ts → board.ts, OrderServiceTests.cs → OrderService.cs. */
export function subjectByName(testRel: string, files: string[]): string | null {
  const name = testRel.replace(/^.*\//, '');
  const ext = /\.[^.]+$/.exec(name)?.[0] ?? '';
  const full = name.slice(0, name.length - ext.length);
  const stem = full.replace(TEST_NAME, '');
  if (!stem || stem === full) return null;
  const hits = files.filter((f) => !isTestFile(f) && f.replace(/^.*\//, '').toLowerCase() === `${stem}${ext}`.toLowerCase());
  return hits.length === 1 ? hits[0] : null;
}

/**
 * Ties changed code to the docs through a test the docs name: the test imports the file or is
 * named after it. A file the docs also name directly keeps those mentions and gets the test's
 * too, so it shows what it's tested against. Adds `via` mentions in place and returns them.
 */
export function mentionsViaTests(mentions: Map<string, Mention[]>, changed: string[], files: string[], contentOf: (rel: string) => string | null): Map<string, Mention[]> {
  const tests = [...mentions.keys()].filter(isTestFile);
  const covered = new Map<string, string[]>();
  for (const t of tests) {
    const content = contentOf(t) ?? '';
    const subjects = new Set([...importsOf(t, content, files)]);
    const byName = subjectByName(t, files);
    if (byName) subjects.add(byName);
    for (const s of subjects) covered.set(s.toLowerCase(), [...(covered.get(s.toLowerCase()) ?? []), t]);
  }
  for (const f of changed) {
    if (isTestFile(f)) continue;
    const via = covered.get(f.toLowerCase());
    if (!via) continue;
    const added = via.map((t) => {
      const ms = mentions.get(t)!;
      const ids = [...new Set(ms.flatMap((m) => m.ids))];
      return { doc: ms[0].doc, section: ms[0].section, line: ms[0].line, ids, text: `covered by ${t}`, via: t };
    });
    mentions.set(f, [...(mentions.get(f) ?? []), ...added]);
  }
  return mentions;
}

/** Fills `reqs`: the requirements behind the test and requirement IDs a mention names. */
export function addRequirements(mentions: Map<string, Mention[]>, trace: Pick<Trace, 'requirements' | 'tests'>): Map<string, Mention[]> {
  const reqText = (id: string) => {
    const r = trace.requirements.find((x) => x.id === id);
    return r ? (r.doneWhen ?? r.text).replace(/\s+/g, ' ').slice(0, 160) : '';
  };
  for (const list of mentions.values()) {
    for (const m of list) {
      const ids = new Set<string>();
      for (const id of m.ids) {
        const t = trace.tests.find((x) => x.id === id);
        if (t) t.reqs.forEach((r) => ids.add(r));
        else if (trace.requirements.some((r) => r.id === id)) ids.add(id);
      }
      m.reqs = [...ids].map((id) => ({ id, text: reqText(id) }));
    }
  }
  return mentions;
}
