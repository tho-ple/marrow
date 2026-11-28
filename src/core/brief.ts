/**
 * "What it is" for the overview: what a work item is about, from the best doc it has.
 * spec.md → its "In short"; no spec (not every item runs the full workflow) → the ticket's
 * description, scope and acceptance criteria. `gistOf` gives every doc a title and a one-line
 * gist, so the docs list is more than file names. Plain text work, no LLM.
 */
import { section } from './overview';
import { parseTrace } from './why';

export interface DocGist {
  name: string;
  title: string;
  gist: string;
}

export interface Brief {
  source: 'spec' | 'ticket' | 'none';
  /** File name the summary comes from. */
  file: string | null;
  /** Markdown: the summary (spec "In short", or ticket description + scope). */
  summary: string | null;
  /** Ticket acceptance criteria, one markdown line each. */
  criteria: string[];
  /** Requirement count, when the source is the spec. */
  requirements: number | null;
}

const norm = (s: string) => s.replace(/\r\n/g, '\n');

/** A one-line "Status: … · Written …" paragraph says nothing about the content. */
const META = /^\**(status|track|spec|written|key|date|ticket)\b[^\n]*$/i;
const isBody = (p: string) => !META.test(p);

/** Body paragraphs: no title, no blockquote notes, no headings, no meta lines. */
function firstParagraphs(md: string, max: number): string | null {
  const out: string[] = [];
  let cur: string[] = [];
  const flush = () => {
    if (cur.length) out.push(cur.join('\n'));
    cur = [];
  };
  let fence = false;
  for (const line of norm(md).split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence || /^#{1,6}\s/.test(line) || /^\s*>/.test(line) || /^---\s*$/.test(line)) {
      flush();
      continue;
    }
    if (!line.trim()) flush();
    else cur.push(line);
    if (out.filter(isBody).length >= max) break;
  }
  flush();
  const text = out.filter(isBody).slice(0, max).join('\n\n').trim();
  return text || null;
}

function listItems(md: string | null): string[] {
  if (!md) return [];
  const items: string[] = [];
  for (const line of norm(md).split('\n')) {
    const m = /^\s{0,3}(?:[-*]|\d+[.)])\s+(.*)$/.exec(line);
    if (m) items.push(m[1].trim());
    else if (items.length && /^\s{2,}\S/.test(line)) items[items.length - 1] += ' ' + line.trim();
  }
  return items;
}

const plain = (s: string) =>
  s
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

function clip(s: string, n: number): string {
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), n - 20)).replace(/[\s,;:.·-]+$/, '') + ' …';
}

export function gistOf(name: string, md: string): DocGist {
  const text = norm(md);
  const h1 = /^#\s+(.+)$/m.exec(text)?.[1];
  const title = plain(h1 ?? name.replace(/\.md$/i, ''));
  // A note right under the title ("> Written at intake …") says what the doc is, so it may serve.
  const para = firstParagraphs(text, 1) ?? /^\s*>\s*(.+)$/m.exec(text)?.[1] ?? '';
  return { name, title, gist: clip(plain(para), 180) };
}

export function buildBrief(docs: Array<{ name: string; md: string }>): Brief {
  const by = new Map(docs.map((d) => [d.name.toLowerCase(), d.md]));
  const spec = by.get('spec.md');
  if (spec?.trim()) {
    const summary = section(spec, /^(\d+\.\s*)?(in short|summary|overview)\b/i) ?? firstParagraphs(spec, 2);
    return { source: 'spec', file: 'spec.md', summary, criteria: [], requirements: parseTrace(spec, '').requirements.length };
  }

  const ticket = by.get('ticket.md');
  if (ticket?.trim()) {
    const description = section(ticket, /^(\d+\.\s*)?(description|what|problem|summary)\b/i) ?? firstParagraphs(ticket, 3);
    const scope = section(ticket, /^scope\b/i);
    const summary = [description, scope ? `**Scope**\n\n${scope}` : null].filter(Boolean).join('\n\n') || null;
    return { source: 'ticket', file: 'ticket.md', summary, criteria: listItems(section(ticket, /^(acceptance criteria|ac)\b/i)), requirements: null };
  }
  return { source: 'none', file: null, summary: null, criteria: [], requirements: null };
}
