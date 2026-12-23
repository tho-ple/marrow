/** Intake (FLOW-1): pasted Jira text → `ticket.md` + `task.md`. */

export interface Ticket {
  key: string;
  title: string;
  description: string;
  criteria: string[];
  raw: string;
}

const KEY = /\b([A-Z][A-Z0-9]+-\d+)\b/;
const AC_HEAD = /^\s*(?:#+\s*)?(acceptance criteria|akzeptanzkriterien|ac)\s*:?\s*$/i;
const DESC_HEAD = /^\s*(?:#+\s*)?(description|beschreibung)\s*:?\s*$/i;
const OTHER_HEAD = /^\s*(?:#+\s*)?[A-Za-zÄÖÜäöü][\w ÄÖÜäöü]{1,40}:?\s*$/;

/**
 * Reads what Jira gives when I copy a ticket: the key somewhere at the top, the title
 * (on the key's line or the next line), then sections. Lenient on purpose.
 */
export function parseJira(text: string): Ticket | null {
  const raw = text.replace(/\r\n/g, '\n').trim();
  if (!raw) return null;
  const lines = raw.split('\n');
  const keyLine = lines.findIndex((l) => KEY.test(l));
  if (keyLine === -1) return null;
  const key = KEY.exec(lines[keyLine])![1];

  let title = lines[keyLine].replace(/^#+\s*/, '').replace(KEY, '').replace(/^[\s:–—-]+/, '').trim();
  let rest = keyLine + 1;
  if (!title) {
    while (rest < lines.length && !lines[rest].trim()) rest++;
    if (rest < lines.length && !AC_HEAD.test(lines[rest]) && !DESC_HEAD.test(lines[rest])) {
      title = lines[rest].replace(/^#+\s*/, '').trim();
      rest++;
    }
  }

  const desc: string[] = [];
  const criteria: string[] = [];
  let section: 'desc' | 'ac' | 'other' = 'desc';
  for (const line of lines.slice(rest)) {
    if (AC_HEAD.test(line)) {
      section = 'ac';
      continue;
    }
    if (DESC_HEAD.test(line)) {
      section = 'desc';
      continue;
    }
    if (section === 'ac') {
      const item = line.replace(/^\s*(?:[-*•]|\d+[.)]|\[[ xX]\])\s*/, '').trim();
      if (!item) continue;
      if (OTHER_HEAD.test(line) && !/^\s*([-*•]|\d+[.)])/.test(line) && line.trim().endsWith(':')) {
        section = 'other';
        desc.push(line);
        continue;
      }
      criteria.push(item);
    } else {
      desc.push(line);
    }
  }
  return { key, title: title || key, description: desc.join('\n').trim(), criteria, raw };
}

export function ticketMd(t: Ticket, today: string): string {
  const ac = t.criteria.length > 0 ? t.criteria.map((c) => `- ${c}`).join('\n') : '_none given_';
  return `# ${t.key}: ${t.title}

> Pasted at intake on ${today}. This is the input to the work item; it is not edited afterwards.

## Description
${t.description || '_none given_'}

## Acceptance criteria
${ac}

<details><summary>Pasted text</summary>

\`\`\`text
${t.raw.replace(/```/g, '`​``')}
\`\`\`
</details>
`;
}

export function taskMd(
  t: Pick<Ticket, 'key' | 'title'>,
  o: { phase: string; repo: string; branch: string; base: string; logLine: string },
): string {
  const v = (s: string) => (/^[\s"']|[:#]\s|\s$/.test(s) ? JSON.stringify(s) : s);
  return `---
key: ${t.key}
title: ${v(t.title)}
phase: ${o.phase}
repo: ${v(o.repo)}
branch: ${o.branch}
base: ${o.base}
---

# Log

- ${o.logLine}
`;
}

// ---------- any text, or none (not only Jira) ----------

export interface Intake {
  /** From the text (a Jira key near the top) or made up from the repo name. */
  key: string;
  title: string;
  /** What goes into ticket.md; null when there is no text. */
  ticket: string | null;
  fromJira: boolean;
  /** The folder is this key's worktree and the item is there already: open it, make no second one. */
  exists?: boolean;
}

/** The key a worktree folder is named after: "shop-SHOP-42". In lower case only when that item exists. */
export function folderKey(repoName: string, existing: string[]): string | null {
  const key = /(?:^|[-_ ])([A-Za-z][A-Za-z0-9]+-\d+)$/.exec(repoName)?.[1];
  if (!key) return null;
  return existing.find((k) => k.toLowerCase() === key.toLowerCase()) ?? (key === key.toUpperCase() ? key : null);
}

/** Key prefix from the repo folder: "cockpit" → "COCKPIT", "gym app" → "GYMAPP". */
export function keyPrefix(repoName: string): string {
  let p = repoName.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z]/.test(p)) p = `W${p}`;
  if (p.length < 2) p = `${p}W`;
  return p.slice(0, 12);
}

/** The next free "<PREFIX>-<n>" among the existing work item folders. */
export function nextKey(prefix: string, existing: string[]): string {
  let max = 0;
  for (const k of existing) {
    const m = new RegExp(String.raw`^${prefix}-(\d+)$`, 'i').exec(k);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${max + 1}`;
}

const firstLine = (text: string) =>
  text
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find(Boolean) ?? '';

/**
 * What the new work item will be. A Jira ticket (key in its first lines) keeps its key and
 * title; any other text is a prompt or a note, and an empty text is fine too.
 */
export function planIntake(text: string, title: string, repoName: string, existing: string[]): Intake {
  const raw = text.replace(/\r\n/g, '\n').trim();
  // Jira when the text starts with the key, or a top line is just the key (or a breadcrumb
  // ending in it). A prompt that mentions some ticket further on is not a ticket.
  const top = raw.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3);
  const isJira = /^[#[\s]*[A-Z][A-Z0-9]+-\d+\b/.test(top[0] ?? '') || top.some((l) => l.length < 80 && /(^|[\s/>›])[A-Z][A-Z0-9]+-\d+\]?\s*$/.test(l));
  const jira = isJira ? parseJira(raw) : null;
  if (jira) return { key: jira.key, title: title.trim() || jira.title, ticket: null, fromJira: true };
  const own = folderKey(repoName, existing);
  const key = own ?? nextKey(keyPrefix(repoName), existing);
  const t = title.trim() || firstLine(raw).slice(0, 80) || key;
  return { key, title: t, ticket: raw || null, fromJira: false, ...(own && existing.includes(own) ? { exists: true } : {}) };
}

export function freeTicketMd(key: string, title: string, text: string, today: string): string {
  return `# ${key}: ${title}

> Written at intake on ${today}. This is the input to the work item; it is not edited afterwards.

${text.trim()}
`;
}
