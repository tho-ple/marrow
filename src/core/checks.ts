/**
 * The spec check `/spec` runs through `cockpit-cli check <KEY> spec`: what it is told is wrong is
 * exactly what Cockpit's own parser (parseTrace) would trip over. The spec is the one contract
 * left (COCKPIT-4); nothing else the agent writes is checked. No LLM involved.
 */
import { docSize } from './docsPane';
import { parseTrace } from './why';

/** The spec is re-read in every later session, so it stays short. */
export const SPEC_BUDGET = 2500;

export interface CheckResult {
  ok: boolean;
  /** One line: size, counts. */
  summary: string;
  problems: string[];
}

const norm = (s: string) => s.replace(/\r\n/g, '\n');

function sizeLine(text: string, problems: string[]): string {
  const tokens = docSize(text).tokens;
  if (tokens > SPEC_BUDGET) problems.push(`spec.md is ${tokens} tokens, over its budget of ${SPEC_BUDGET}: cut prose, not IDs`);
  return `${tokens}/${SPEC_BUDGET} tokens`;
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
  const size = sizeLine(spec, problems);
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
