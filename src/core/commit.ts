/**
 * Proposed commits: a commit is the smallest step to the next working version. When a session
 * leaves code changed, Cockpit drafts a message; I review the diff and commit (or not).
 */
import type { DiffFile } from './diff';

const MAX_DIFF = 24_000;

/** The draft is text in, text out: the diff is untrusted input, so there is nothing it could make Claude do. */
export const DRAFT_ARGS = ['-p', '--tools', '', '--strict-mcp-config'];

/** What `claude -p` gets to draft the message from (sent on stdin, so its size doesn't matter to Windows). */
export function commitPrompt(o: { key: string; title: string; stat: string; diff: string; files: string[] }): string {
  const diff = o.diff.length > MAX_DIFF ? `${o.diff.slice(0, MAX_DIFF)}\n… (diff cut here)` : o.diff;
  return [
    'Write the git commit message for the changes below.',
    'First line: what the change does, imperative, at most 72 characters, no trailing period.',
    'Then, only if it helps, a blank line and up to three short lines on why.',
    'Answer with the message only: no quotes, no code fences, no preamble.',
    '',
    `Work item: ${o.key}${o.title && o.title !== o.key ? ` ${o.title}` : ''}`,
    '',
    'Changed files:',
    ...o.files.map((f) => `- ${f}`),
    '',
    o.stat.trim(),
    '',
    diff.trim(),
  ].join('\n');
}

/** Claude's answer, made into a message: no fences or quotes around it, no chatter before it. */
export function cleanDraft(out: string): string | null {
  let t = out.replace(/\r\n/g, '\n').trim();
  const fenced = /^```[a-z]*\n([\s\S]*?)\n```$/i.exec(t);
  if (fenced) t = fenced[1].trim();
  t = t.replace(/^(here(?:'s| is) (?:the|a) commit message:?|commit message:)\s*/i, '').trim();
  if (/^".*"$/s.test(t) || /^'.*'$/s.test(t)) t = t.slice(1, -1).trim();
  return t ? t : null;
}

/** Short, stable hash of a string (FNV-1a), enough to see that something changed. */
export function hashText(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}
