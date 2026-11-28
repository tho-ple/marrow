/** Comments collected in the pane and sent to the session as one prompt (WS-8, WS-3). */

export type Comment =
  | { id: string; kind: 'doc'; file: string; heading: string | null; quote: string; text: string }
  | { id: string; kind: 'diff'; file: string; line: number; lineText: string; text: string };

const quoteBlock = (s: string) =>
  s
    .replace(/^(\s*\r?\n)+|\s+$/g, '')
    .split(/\r?\n/)
    .map((l) => `> ${l}`)
    .join('\n');

export function buildPrompt(comments: Comment[]): string {
  const parts = comments.map((c) => {
    if (c.kind === 'doc') {
      const where = c.heading ? `${c.file} › ${c.heading}` : c.file;
      return `${where}\n${quoteBlock(c.quote)}\n${c.text.trim()}`;
    }
    return `${c.file}:${c.line}\n${quoteBlock(c.lineText)}\n${c.text.trim()}`;
  });
  const intro = comments.length === 1 ? 'My comment on the docs:' : `My ${comments.length} comments on the docs:`;
  return `${intro}\n\n${parts.join('\n\n')}`;
}

export function editComment(list: Comment[], id: string, text: string): Comment[] {
  return list.map((c) => (c.id === id ? { ...c, text } : c));
}

export function deleteComment(list: Comment[], id: string): Comment[] {
  return list.filter((c) => c.id !== id);
}

export type SendTarget = { kind: 'session'; tab: string } | { kind: 'start'; repo: string };

/** "Send" goes to the work item's session I focused last; without one it starts a step. */
export function sendTarget(focusOrder: string[], liveOwnTabs: Map<string, string>, repo: string): SendTarget {
  for (const id of focusOrder) {
    const tab = liveOwnTabs.get(id);
    if (tab) return { kind: 'session', tab };
  }
  const any = [...liveOwnTabs.values()][0];
  return any ? { kind: 'session', tab: any } : { kind: 'start', repo };
}
