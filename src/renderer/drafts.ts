import type { Comment } from '../core/comments';
import { sessionOfTab, state } from './state';

/**
 * Text I typed and didn't send yet, kept on this PC across restarts (localStorage): written a
 * moment after I stop typing, gone once it is sent, and dropped when it has been there too long.
 */

const PREFIX = 'marrow.draft.';
const WAIT_MS = 300;
const MAX_AGE_MS = 60 * 24 * 60 * 60_000;
/** One draft, and all of them (localStorage holds about 5 million characters). */
const MAX_ONE = 200_000;
const MAX_ALL = 2_000_000;

const waiting = new Map<string, { timer: number; value: unknown }>();

function write(key: string, value: unknown): void {
  try {
    const text = JSON.stringify({ at: Date.now(), v: value });
    // Too large to keep: the last one that fitted would be wrong, so none.
    if (text.length > MAX_ONE) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, text);
  } catch {
    /* full: what is on screen is still there */
  }
}

/** Keeps a draft; null forgets it (at once, so nothing sent comes back). */
export function saveDraft(key: string, value: unknown): void {
  const w = waiting.get(key);
  if (w) clearTimeout(w.timer);
  waiting.delete(key);
  if (value === null || value === '') {
    localStorage.removeItem(PREFIX + key);
    return;
  }
  const timer = window.setTimeout(() => {
    waiting.delete(key);
    write(key, value);
  }, WAIT_MS);
  waiting.set(key, { timer, value });
}

export function loadDraft(key: string): unknown {
  const w = waiting.get(key);
  if (w) return w.value;
  try {
    return (JSON.parse(localStorage.getItem(PREFIX + key) ?? 'null') as { v?: unknown } | null)?.v ?? null;
  } catch {
    return null;
  }
}

export const textDraft = (key: string): string => {
  const v = loadDraft(key);
  return typeof v === 'string' ? v : '';
};

function flush(): void {
  for (const [key, w] of waiting) {
    clearTimeout(w.timer);
    write(key, w.value);
  }
  waiting.clear();
}
window.addEventListener('pagehide', flush);
window.addEventListener('blur', flush);

/** Old drafts go, and the oldest ones when there are too many. */
export function pruneDrafts(now = Date.now()): void {
  const all: Array<{ key: string; at: number; size: number }> = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!;
    if (!key.startsWith(PREFIX)) continue;
    const text = localStorage.getItem(key) ?? '';
    let at = 0;
    try {
      at = Number((JSON.parse(text) as { at?: number }).at) || 0;
    } catch {
      /* unreadable: the oldest */
    }
    all.push({ key, at, size: text.length });
  }
  let total = 0;
  for (const d of all.sort((a, b) => b.at - a.at)) {
    total += d.size;
    if (now - d.at > MAX_AGE_MS || total > MAX_ALL) localStorage.removeItem(d.key);
  }
}

// ---------- chats ----------

/** A chat's draft belongs to its Claude session, so resuming it brings the text back; until the session has an id, to its tab. */
export function chatDraftKey(tab: string): string {
  const id = sessionOfTab(tab)?.session.id ?? state.tabs.get(tab)?.info.session;
  return id ? `chat.${id}` : `tab.${tab}`;
}

/** The key of the composer an input sits in; null before it is on the page. */
export function composerKey(input: HTMLElement): string | null {
  const tab = input.closest<HTMLElement>('.chat[data-tab]')?.dataset.tab;
  return tab ? chatDraftKey(tab) : null;
}

/** Puts the draft back into a chat that just opened, unless there is text already. */
export function restoreChatDraft(chat: HTMLElement): void {
  const input = chat.querySelector<HTMLTextAreaElement>('.composer-input');
  const text = input && !input.value ? textDraft(chatDraftKey(chat.dataset.tab ?? '')) : '';
  if (!input || !text) return;
  input.value = text;
  input.dispatchEvent(new Event('input'));
}

/** A session got its id: what I typed before moves from the tab to the session. */
export function moveTabDrafts(): void {
  for (const tab of state.tabs.keys()) {
    const key = chatDraftKey(tab);
    if (key === `tab.${tab}`) continue;
    const text = textDraft(`tab.${tab}`);
    if (!text) continue;
    saveDraft(`tab.${tab}`, null);
    if (!textDraft(key)) saveDraft(key, text);
  }
}

/** The tab is gone: without a session, nothing can bring its draft back. */
export const dropTabDraft = (tab: string): void => saveDraft(`tab.${tab}`, null);

// ---------- review comments ----------

const isComment = (c: any): c is Comment => !!c && typeof c.id === 'string' && typeof c.text === 'string' && typeof c.file === 'string' && (c.kind === 'doc' ? typeof c.quote === 'string' : c.kind === 'diff' && typeof c.lineText === 'string');

/** The comments of each item, kept until they are sent. */
export class KeptComments extends Map<string, Comment[]> {
  override get(item: string): Comment[] | undefined {
    if (!this.has(item)) {
      const v = loadDraft(`comments.${item}`);
      if (Array.isArray(v)) super.set(item, v.filter(isComment));
    }
    return super.get(item);
  }
  override set(item: string, list: Comment[]): this {
    saveDraft(`comments.${item}`, list.length ? list : null);
    return super.set(item, list);
  }
}
