/**
 * Deterministic checks for the docs the workflow skills write. The skills run them through
 * `cockpit-cli check`, so what a skill is told is wrong is exactly what Cockpit's own parsers
 * (parseTrace, findCodeRefs, docSize) would trip over. No LLM involved.
 */
import { findCodeRefs, findSymbolLine, resolvePath } from './coderefs';
import { docSize } from './docsPane';
import { section } from './overview';
import { parseTrace } from './why';

export interface CheckResult {
  ok: boolean;
  /** One line: size, counts. */
  summary: string;
  problems: string[];
}

const norm = (s: string) => s.replace(/\r\n/g, '\n');

function sizeLine(rel: string, text: string, problems: string[]): string {
  const s = docSize(rel, text);
  if (s.over) problems.push(`${rel} is ${s.tokens} tokens, over its budget of ${s.budget}: cut prose, not IDs`);
  return s.budget ? `${s.tokens}/${s.budget} tokens` : `${s.tokens} tokens`;
}

function duplicates(ids: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of ids) (seen.has(id) ? dup : seen).add(id);
  return [...dup];
}

/** Ticket acceptance criteria, numbered like parseTrace numbers them. */
function ticketCriteria(ticket: string): number {
  const crit = norm(ticket).split(/^##\s*Acceptance criteria\s*$/im)[1] ?? '';
  let n = 0;
  for (const l of crit.split('\n')) {
    if (/^##\s/.test(l)) break;
    if (/^\s*(?:[-*]|\d+\.)\s+/.test(l)) n++;
  }
  return n;
}

export function checkSpec(spec: string, ticket = ''): CheckResult {
  const problems: string[] = [];
  const size = sizeLine('spec.md', spec, problems);
  const t = parseTrace(spec, '', ticket);
  const ids = t.requirements.map((r) => r.id);
  if (ids.length === 0) problems.push('no requirements found: each one is a list item starting with **ID-n**');
  for (const d of duplicates(ids)) problems.push(`${d} is used twice`);
  for (const r of t.requirements) if (!r.doneWhen) problems.push(`${r.id} has no "Done when:"`);

  if (t.reasons.length === 0) {
    problems.push('no acceptance-criteria map: lines like "AC1  ── ID-1 ID-2" under "Why each requirement exists"');
  } else {
    const mapped = new Set(t.reasons.flatMap((r) => r.reqs));
    for (const id of ids) if (!mapped.has(id)) problems.push(`${id} is in no AC line of the map (scope creep, or the map misses it)`);
    for (const r of t.reasons) for (const id of r.reqs) if (!ids.includes(id)) problems.push(`the map names ${id} (${r.id}), which isn't a requirement`);
    const acs = new Set(t.reasons.filter((r) => r.id.startsWith('AC')).map((r) => r.id));
    for (let i = 1; i <= ticketCriteria(ticket); i++) if (!acs.has(`AC${i}`)) problems.push(`ticket criterion AC${i} is missing from the map`);
  }
  return { ok: problems.length === 0, summary: `spec.md · ${size} · ${ids.length} requirements`, problems };
}

const TEST_LINE = /^\s*[-*]\s+\*\*([TM]\d{2,})\*\*/;

export interface RepoView {
  files: string[];
  read: (rel: string) => string | null;
}

export function checkTestplan(spec: string, testplan: string, repo?: RepoView): CheckResult {
  const problems: string[] = [];
  const size = sizeLine('testplan.md', testplan, problems);
  const t = parseTrace(spec, testplan);
  const reqIds = new Set(t.requirements.map((r) => r.id));
  const parsed = new Set(t.tests.map((x) => x.id));

  const lines = norm(testplan).split('\n');
  const raw = lines.map((l, i) => ({ l, i, m: TEST_LINE.exec(l) })).filter((x) => x.m);
  for (const x of raw) {
    if (!parsed.has(x.m![1])) problems.push(`line ${x.i + 1}: ${x.m![1]} doesn't parse: write "- **${x.m![1]}** <level> · REQ-1 REQ-2. <behaviour>"`);
  }
  for (const d of duplicates(raw.map((x) => x.m![1]))) problems.push(`${d} is used twice`);
  for (const test of t.tests) {
    if (test.reqs.length === 0) problems.push(`${test.id} names no requirement after the "·"`);
    for (const r of test.reqs) if (reqIds.size > 0 && !reqIds.has(r)) problems.push(`${test.id} names ${r}, which isn't in the spec`);
  }

  const covered = new Set(t.tests.flatMap((x) => x.reqs));
  const notTested = section(testplan, /^Not tested/i) ?? '';
  for (const id of reqIds) {
    if (!covered.has(id) && !new RegExp(`\\b${id}\\b`).test(notTested)) problems.push(`${id} has no test and isn't under "## Not tested"`);
  }

  let links = 0;
  if (repo) {
    for (const x of raw) {
      // The build link is the last "→" and starts with a path; an arrow inside the sentence isn't one.
      const tail = x.l.slice(x.l.lastIndexOf('→') + 1);
      if (!x.l.includes('→') || !/^\s*`?[\w./-]+\.\w+/.test(tail)) continue;
      for (const ref of findCodeRefs(tail)) {
        links++;
        const file = resolvePath(ref.path, repo.files);
        if (!file) {
          problems.push(`${x.m![1]} links ${ref.path}, which isn't in the repo`);
          continue;
        }
        const content = repo.read(file);
        if (ref.symbol && content !== null && findSymbolLine(content, ref.symbol) === null) {
          problems.push(`${x.m![1]}: "${ref.symbol}" not found in ${file}`);
        }
      }
    }
  }
  const auto = t.tests.filter((x) => x.id.startsWith('T')).length;
  return {
    ok: problems.length === 0,
    summary: `testplan.md · ${size} · ${auto} automated, ${t.tests.length - auto} manual · ${covered.size}/${reqIds.size} requirements covered${repo ? ` · ${links} links checked` : ''}`,
    problems,
  };
}

/** Headings (or bold labels) each skill's doc must have, so Cockpit and the next skill find them. */
export const DOC_SHAPES: Record<string, string[]> = {
  'handoff.md': ['## Goal', '## Done', '## Now', '## Next', '## Open questions', '## Key files'],
  'debrief.md': ['## Critical parts', '## Surprising', '## Deviations from the spec, and why', '## Unplanned fixes'],
  'review.md': ['**Result:**', '## Findings', '## Questions for you', '## Checked and fine'],
  'validate.md': ['**Result:**', '## Requirements', '## Gaps to fix'],
  'reproduce.md': ['## What the user sees', '## How to reproduce', '## Root cause', '## Fix boundary', "## How we'll know it's fixed", '## Ruled out'],
  'arch-gate.md': ['**Level:**', '| Signal |'],
  'build.md': ['## Progress', '## Notes for the debrief'],
  'pr.md': [],
};

export function checkShape(rel: string, md: string): CheckResult {
  const name = rel.split('/').pop()!.toLowerCase();
  const need = DOC_SHAPES[name] ?? [];
  const lines = norm(md).split('\n');
  const problems: string[] = [];
  const size = sizeLine(rel, md, problems);
  for (const h of need) {
    const found = h.startsWith('#') ? lines.some((l) => l.trim().toLowerCase() === h.toLowerCase()) : lines.some((l) => l.includes(h));
    if (!found) problems.push(`missing "${h}"`);
  }
  if (name === 'arch-gate.md' && !/\*\*Level:\*\*\s*(none|note|architecture)\b/i.test(md)) problems.push('"**Level:**" must be none, note or architecture');
  return { ok: problems.length === 0, summary: `${rel} · ${size}`, problems };
}

// ---------- arch-gate precheck ----------

/** Words in a spec that hint at an architecturally significant requirement (see the arch-gate skill). */
export const SIGNALS: Array<{ signal: string; re: RegExp }> = [
  { signal: 'boundary', re: /\b(api|apis|endpoints?|webhooks?|queues?|brokers?|third[- ]party|external (system|service)s?|file formats?|protocols?|grpc|rest|sdk)\b/i },
  { signal: 'hard to undo', re: /\b(migrat\w*|schemas?|database|db|tables?|columns?|persist\w*|data model)\b/i },
  { signal: 'contract', re: /\b(dtos?|contracts?|payloads?|events?|other teams?|consumers?|public interface)\b/i },
  { signal: 'variation seam', re: /\b(per[- ](tenant|customer|client)|configurable|pluggable|plugins?|providers?|for now|later also|later on)\b/i },
  { signal: 'cross-cutting', re: /\b(retr(y|ies)|idempoten\w*|concurren\w*|parallel|race|locking|throughput|latency|\d+\s?ms|per second|audit\w*|permissions?|roles?|authori[sz]\w*|authenticat\w*|encrypt\w*)\b/i },
  { signal: 'state machine', re: /\b(lifecycles?|state machines?|transitions?|approvals?|workflows?|statuses)\b/i },
];

export interface PrecheckLimits {
  maxRequirements: number;
  maxTokens: number;
}

export const PRECHECK_LIMITS: PrecheckLimits = { maxRequirements: 6, maxTokens: 1200 };

export interface Precheck {
  pass: boolean;
  requirements: number;
  tokens: number;
  hits: Array<{ signal: string; line: number; word: string; text: string }>;
  /** Why it passed or not, one line. */
  reason: string;
}

/**
 * The cheap half of the arch gate: a small spec without any signal word can't need design, so
 * level "none" is decided here and no Claude session is started. Anything else goes to the skill,
 * which gets the hits as its starting list. Text under "Out of scope" doesn't count.
 */
export function archgatePrecheck(spec: string, limits: PrecheckLimits = PRECHECK_LIMITS): Precheck {
  const t = parseTrace(spec, '');
  const tokens = docSize('spec.md', spec).tokens;
  const hits: Precheck['hits'] = [];
  let skip = false;
  norm(spec)
    .split('\n')
    .forEach((text, i) => {
      if (/^#{1,4}\s/.test(text)) skip = /out of scope/i.test(text);
      if (skip || /^#{1,4}\s/.test(text)) return;
      for (const s of SIGNALS) {
        const m = s.re.exec(text);
        if (m) hits.push({ signal: s.signal, line: i + 1, word: m[0], text: text.trim().slice(0, 120) });
      }
    });
  const n = t.requirements.length;
  const why: string[] = [];
  if (n === 0) why.push('no requirements found');
  if (n > limits.maxRequirements) why.push(`${n} requirements > ${limits.maxRequirements}`);
  if (tokens > limits.maxTokens) why.push(`${tokens} tokens > ${limits.maxTokens}`);
  if (hits.length > 0) why.push(`${hits.length} signal word${hits.length === 1 ? '' : 's'} (${[...new Set(hits.map((h) => h.signal))].join(', ')})`);
  const pass = why.length === 0;
  return {
    pass,
    requirements: n,
    tokens,
    hits,
    reason: pass ? `small spec (${n} requirements, ${tokens} tokens), no signal words → level none` : `needs /arch-gate: ${why.join(', ')}`,
  };
}

export function precheckDoc(key: string, p: Precheck, date: string): string {
  return [
    `# Arch gate · ${key}`,
    '',
    `**Level:** none · decided by the precheck, no Claude session · ${date}`,
    '',
    `${p.requirements} requirements, ${p.tokens} tokens, no signal words in the spec ` +
      `(limits: ≤ ${PRECHECK_LIMITS.maxRequirements} requirements, ≤ ${PRECHECK_LIMITS.maxTokens} tokens).`,
    '',
    '| Signal | Spec | Covered by | Decision |',
    '|---|---|---|---|',
    '| (none found) | | | build inside the existing code |',
    '',
    'Disagree? Move the card back to arch-gate and run `/arch-gate ' + key + ' note` (or `architecture`).',
    '',
  ].join('\n');
}
