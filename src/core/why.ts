/**
 * "Why?" on a line of the spec or the test plan (WS-4): which requirement it belongs to, which
 * ticket acceptance criterion or vision point that serves, and how it's tested. Built only
 * from what's in the docs: requirement details (`**ID** …`), the "why each requirement exists"
 * map in the spec, and the requirement IDs in the test plan's details.
 */

export interface Requirement {
  id: string;
  text: string;
  doneWhen: string | null;
  section: string;
}

export interface TestEntry {
  id: string;
  level: string;
  reqs: string[];
  text: string;
  section: string;
}

export interface Reason {
  /** e.g. "AC1" or `vision "docs come to me"`. */
  id: string;
  text: string;
}

export interface Trace {
  requirements: Requirement[];
  sections: Map<string, Requirement[]>;
  reasons: Array<Reason & { reqs: string[] }>;
  tests: TestEntry[];
  testSections: Map<string, TestEntry[]>;
}

export interface WhyAnswer {
  /** How sure: the line names the ID, or it was matched by its words, or only its section is known. */
  match: 'id' | 'words' | 'section' | 'none';
  items: Array<{ req: Requirement; serves: Reason[]; tests: TestEntry[] }>;
  /** Test plan entries the line is about (test plan lines only). */
  tests: TestEntry[];
}

const REQ_ID = /\b([A-Z]{2,}-\d+)\b/g;
const TEST_ID = /\b([TM]\d{2,})\b/g;

function expandIds(text: string): string[] {
  const out: string[] = [];
  const re = /\b([A-Z]{2,})-(\d+)(?:\.\.(\d+))?\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const from = Number(m[2]);
    const to = m[3] ? Number(m[3]) : from;
    for (let n = from; n <= to && n - from < 100; n++) out.push(`${m[1]}-${n}`);
  }
  return out;
}

/** Joins a list item with its indented continuation lines. */
function listItems(lines: string[]): Array<{ text: string; section: string }> {
  const out: Array<{ text: string; section: string }> = [];
  let section = '';
  let cur: { text: string; section: string } | null = null;
  for (const line of lines) {
    const h = /^#{2,4}\s+(.*)$/.exec(line);
    if (h) {
      section = h[1].trim();
      cur = null;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      cur = { text: line.replace(/^\s*[-*]\s+/, '').trim(), section };
      out.push(cur);
    } else if (cur && /^\s+\S/.test(line)) {
      cur.text += ' ' + line.trim();
    } else {
      cur = null;
    }
  }
  return out;
}

const strip = (s: string) => s.replace(/\*\*|`|_/g, '');

export function parseTrace(spec: string, testplan: string, ticket = ''): Trace {
  const specLines = spec.replace(/\r\n/g, '\n').split('\n');
  const requirements: Requirement[] = [];
  const sections = new Map<string, Requirement[]>();
  for (const item of listItems(specLines)) {
    const m = /^\*\*([A-Z]{2,}-\d+)\*\*\s*(.*)$/.exec(item.text);
    if (!m) continue;
    const text = strip(m[2]).trim();
    const dw = /Done when:\s*(.*)$/i.exec(text);
    const req: Requirement = { id: m[1], text, doneWhen: dw ? dw[1].trim() : null, section: item.section };
    requirements.push(req);
    const list = sections.get(item.section) ?? [];
    list.push(req);
    sections.set(item.section, list);
  }

  // AC texts: "AC1 whole day in it (...) · AC2 ..." in the spec (numbered from the ticket).
  const acText = new Map<string, string>();
  const acLine = specLines.find((l) => /\bAC1\b/.test(l) && /·/.test(l) && !/──/.test(l));
  if (acLine) {
    const joined = specLines.slice(specLines.indexOf(acLine), specLines.indexOf(acLine) + 4).join(' ');
    for (const part of joined.split('·')) {
      const m = /\b(AC\d+)\s+(.+?)\s*$/.exec(part.trim());
      if (m) acText.set(m[1], m[2].replace(/```.*$/, '').trim());
    }
  }
  if (acText.size === 0 && ticket) {
    const crit = ticket.replace(/\r\n/g, '\n').split(/^##\s*Acceptance criteria\s*$/im)[1] ?? '';
    let n = 0;
    for (const l of crit.split('\n')) {
      if (/^##\s/.test(l)) break;
      const m = /^\s*[-*]\s+(.*)$/.exec(l);
      if (m) acText.set(`AC${++n}`, m[1].trim());
    }
  }

  const reasons: Array<Reason & { reqs: string[] }> = [];
  for (const line of specLines) {
    const m = /^\s*(AC\d+|vision\s+"[^"]+")\s+──\s*(.*)$/.exec(line);
    if (!m) continue;
    const id = m[1].replace(/\s+/g, ' ');
    const text = id.startsWith('AC') ? (acText.get(id) ?? '') : id.replace(/^vision\s+/, 'vision: ');
    reasons.push({ id, text, reqs: expandIds(m[2]) });
  }

  const tests: TestEntry[] = [];
  const testSections = new Map<string, TestEntry[]>();
  for (const item of listItems(testplan.replace(/\r\n/g, '\n').split('\n'))) {
    const m = /^\*\*([TM]\d{2,})\*\*\s*([^·]*?)\s*·\s*(.*)$/.exec(item.text);
    if (!m) continue;
    const rest = m[3];
    const dot = rest.indexOf('. ');
    const idPart = dot === -1 ? rest : rest.slice(0, dot);
    const reqs = expandIds(idPart);
    const entry: TestEntry = { id: m[1], level: m[2].trim(), reqs, text: strip(dot === -1 ? '' : rest.slice(dot + 2)).trim(), section: item.section };
    tests.push(entry);
    const list = testSections.get(item.section) ?? [];
    list.push(entry);
    testSections.set(item.section, list);
  }
  return { requirements, sections, reasons, tests, testSections };
}

const STOP = new Set(
  'that this with from when what which their there they them then than into onto also only same each every have been does done just like make made more most other some such your mine shows show still while where after before about'.split(
    ' ',
  ),
);

function words(s: string): Set<string> {
  const out = new Set<string>();
  for (const w of s.toLowerCase().match(/[a-zäöüß0-9]+/g) ?? []) {
    if (w.length < 4 || STOP.has(w)) continue;
    out.add(w.length > 5 ? w.slice(0, 5) : w); // crude stem: "closing"/"close", "tabs"/"tab"
  }
  return out;
}

function overlap(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n;
}

function bestByWords<T>(line: string, candidates: T[], textOf: (c: T) => string): T[] {
  const lw = words(line);
  let best = 0;
  let hits: T[] = [];
  for (const c of candidates) {
    const n = overlap(lw, words(textOf(c)));
    if (n > best) {
      best = n;
      hits = [c];
    } else if (n === best && n > 0) hits.push(c);
  }
  return best >= 2 ? hits : [];
}

function answerFor(trace: Trace, reqs: Requirement[]): WhyAnswer['items'] {
  return reqs.map((req) => ({
    req,
    serves: trace.reasons.filter((r) => r.reqs.includes(req.id)).map(({ id, text }) => ({ id, text })),
    tests: trace.tests.filter((t) => t.reqs.includes(req.id)),
  }));
}

/** `section` is the nearest heading above the line in the rendered doc. */
export function why(trace: Trace, doc: 'spec' | 'testplan', line: string, section: string | null): WhyAnswer {
  const byId = (ids: string[]) => trace.requirements.filter((r) => ids.includes(r.id));

  if (doc === 'testplan') {
    const named = [...line.matchAll(TEST_ID)].map((m) => m[1]);
    let tests = trace.tests.filter((t) => named.includes(t.id));
    let match: WhyAnswer['match'] = tests.length > 0 ? 'id' : 'none';
    if (tests.length === 0) {
      const pool = (section && trace.testSections.get(section)) || trace.tests;
      tests = bestByWords(line, pool, (t) => `${t.text} ${t.reqs.map((id) => byId([id])[0]?.text ?? '').join(' ')}`);
      match = tests.length > 0 ? 'words' : 'none';
    }
    if (tests.length === 0 && section && trace.testSections.has(section)) {
      tests = trace.testSections.get(section)!;
      match = 'section';
    }
    const ids = [...new Set(tests.flatMap((t) => t.reqs))];
    return { match, items: answerFor(trace, byId(ids)), tests };
  }

  const named = [...new Set([...line.matchAll(REQ_ID)].map((m) => m[1]).concat(expandIds(line)))];
  if (named.length > 0 && byId(named).length > 0) return { match: 'id', items: answerFor(trace, byId(named)), tests: [] };

  const pool = (section && trace.sections.get(section)) || trace.requirements;
  const hits = bestByWords(line, pool, (r) => r.text);
  if (hits.length > 0) return { match: 'words', items: answerFor(trace, hits), tests: [] };
  if (section && trace.sections.has(section)) return { match: 'section', items: answerFor(trace, trace.sections.get(section)!), tests: [] };
  return { match: 'none', items: [], tests: [] };
}
