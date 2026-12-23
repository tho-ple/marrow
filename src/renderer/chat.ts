import { renderDoc } from '../core/render';
import { lineDiff, type DiffRow } from '../core/lineDiff';
import type { ChatBlock, ChatEvent, ChatPermission, PermissionMode } from '../shared/api';
import { $, api, h } from './dom';
import { composerKey, saveDraft, textDraft } from './drafts';
import { icon, type IconName } from './icons';
import { sanitize } from './sanitize';
import { undoDialog } from './undo';

/**
 * CHAT-1: a Claude session as a chat, after t3code: a centred lane of messages, tool calls as
 * quiet one-line rows that open on click, permission requests as cards above the composer, and
 * the composer as a rounded card with the slash commands, the permission mode and send / stop.
 */

const md = (text: string) => sanitize(renderDoc(text).html);
const base = (p: unknown) => String(p ?? '').split(/[\\/]/).pop() ?? '';

interface ChatView {
  tab: string;
  el: HTMLElement;
  scroll: HTMLElement;
  lane: HTMLElement;
  pending: HTMLElement;
  composer: Composer;
  msgs: Map<string, { el: HTMLElement; live: HTMLElement; liveText: string }>;
  tools: Map<string, HTMLElement>;
  commands: string[];
  busy: boolean;
  mode: PermissionMode;
  ended: boolean;
  started: number;
  onOpenChanges: () => void;
  /** Number of the next event to apply; null while the log loads (live events wait). */
  next: number | null;
  early: Array<{ ev: ChatEvent; n: number }>;
  /** Before this moment the keyboard answers nothing: I may not have seen the card yet. */
  armedAt: number;
}

const views = new Map<string, ChatView>();

// ---------- the composer (also used for a spec's first prompt) ----------

const MODES: Array<{ mode: PermissionMode; label: string; title: string }> = [
  { mode: 'default', label: 'Ask first', title: 'Claude asks before it edits files or runs commands' },
  { mode: 'acceptEdits', label: 'Accept edits', title: 'Claude edits files without asking; commands still ask' },
  { mode: 'plan', label: 'Plan', title: 'Claude plans and changes nothing until you approve the plan' },
  { mode: 'auto', label: 'Auto', title: 'Claude checks each step itself and asks only when it is unsure' },
];

export interface Composer {
  el: HTMLElement;
  input: HTMLTextAreaElement;
  setBusy(b: boolean): void;
  setMode(m: PermissionMode): void;
  setCommands(c: string[]): void;
  focus(): void;
}

export function composer(o: {
  placeholder: string;
  commands?: string[];
  onSend: (text: string) => void;
  onStop?: () => void;
  onMode?: (m: PermissionMode) => void;
  extra?: HTMLElement | null;
  /** Where unsent text is kept; a chat's composer finds its own session. */
  draftKey?: string;
}): Composer {
  let commands = o.commands ?? [];
  let busy = false;
  let mode: PermissionMode = 'default';
  let menuSel = 0;
  let shown: string[] = [];
  const input = h('textarea.composer-input', { rows: 1, placeholder: o.placeholder, spellcheck: false }) as HTMLTextAreaElement;
  const menu = h('ul.cmd-menu.hidden', { role: 'listbox' });
  const modeBtn = o.onMode ? (h('button.composer-pill', { type: 'button', title: '' }) as HTMLButtonElement) : null;
  /** Keeps what I typed; a session that got its id meanwhile takes it over from the tab. */
  let keptAs: string | null = null;
  const keep = () => {
    const key = o.draftKey ?? composerKey(input);
    if (keptAs && keptAs !== key) saveDraft(keptAs, null);
    keptAs = key;
    if (key) saveDraft(key, input.value || null);
  };
  const send = h('button.composer-send', { type: 'button', title: 'Send (Enter)', 'aria-label': 'Send' }) as HTMLButtonElement;

  const grow = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 280)}px`;
    send.disabled = !busy && !input.value.trim();
  };
  const drawMode = () => {
    if (!modeBtn) return;
    const m = MODES.find((x) => x.mode === mode)!;
    modeBtn.replaceChildren(h('span.mode-dot', { class: `m-${m.mode}` }), m.label);
    modeBtn.title = `${m.title} · Shift+Tab switches`;
  };
  const nextMode = () => {
    const i = MODES.findIndex((x) => x.mode === mode);
    mode = MODES[(i + 1) % MODES.length].mode;
    drawMode();
    o.onMode?.(mode);
  };
  const drawSend = () => {
    send.replaceChildren(busy && !input.value.trim() ? h('span.stop-sq') : icon('send', 16));
    send.classList.toggle('stop', busy && !input.value.trim());
    send.title = busy && !input.value.trim() ? 'Stop (Esc)' : 'Send (Enter)';
    send.disabled = !busy && !input.value.trim();
  };
  const drawMenu = () => {
    const m = /^\/(\S*)$/.exec(input.value);
    shown = m ? commands.filter((c) => c.toLowerCase().includes(m[1].toLowerCase())).slice(0, 8) : [];
    menuSel = Math.min(menuSel, Math.max(0, shown.length - 1));
    menu.classList.toggle('hidden', shown.length === 0);
    menu.replaceChildren(
      ...shown.map((c, i) => h('li', { class: i === menuSel ? 'sel' : '', onmousedown: (e: MouseEvent) => (e.preventDefault(), pick(c)) }, h('span.cmd-slash', { text: '/' }), h('span', { text: c }))),
    );
  };
  const pick = (c: string) => {
    input.value = `/${c} `;
    shown = [];
    menu.classList.add('hidden');
    grow();
    drawSend();
    keep();
    input.focus();
  };
  const submit = () => {
    const text = input.value.trim();
    if (!text) {
      if (busy) o.onStop?.();
      return;
    }
    input.value = '';
    keep();
    grow();
    drawMenu();
    drawSend();
    o.onSend(text);
  };
  input.addEventListener('input', () => {
    grow();
    drawMenu();
    drawSend();
    keep();
  });
  input.addEventListener('keydown', (e) => {
    if (shown.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      menuSel = (menuSel + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length;
      drawMenu();
    } else if (shown.length && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && input.value.trim() !== `/${shown[menuSel]}`))) pick(shown[menuSel]);
    else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) submit();
    else if (e.key === 'Tab' && e.shiftKey && modeBtn) nextMode();
    else if (e.key === 'Escape' && busy) o.onStop?.();
    else return;
    e.preventDefault();
  });
  send.addEventListener('click', submit);
  modeBtn?.addEventListener('click', nextMode);

  const el = h(
    'div.composer',
    { onclick: (e: MouseEvent) => (e.target as HTMLElement).closest('button') || input.focus() },
    menu,
    h('div.composer-body', {}, input),
    h('div.composer-foot', {}, modeBtn, o.extra ?? null, h('span.spacer'), h('span.composer-hint', { text: '/ for commands' }), send),
  );
  if (o.draftKey) {
    input.value = textDraft(o.draftKey);
    requestAnimationFrame(grow);
  }
  drawMode();
  drawSend();
  return {
    el,
    input,
    setBusy: (b) => {
      busy = b;
      drawSend();
    },
    setMode: (m) => {
      mode = m;
      drawMode();
    },
    setCommands: (c) => {
      commands = c;
    },
    focus: () => input.focus(),
  };
}

// ---------- one chat ----------

export function createChat(tab: string, host: HTMLElement, onOpenChanges: () => void, onTerminal: () => void): HTMLElement {
  const lane = h('div.chat-lane.chat-log');
  const scroll = h('div.chat-scroll', {}, lane);
  const pending = h('div.chat-pending');
  const v: ChatView = {
    tab,
    el: null as unknown as HTMLElement,
    scroll,
    lane,
    pending,
    composer: null as unknown as Composer,
    msgs: new Map(),
    tools: new Map(),
    commands: [],
    busy: false,
    mode: 'default',
    ended: false,
    started: 0,
    onOpenChanges,
    next: null,
    early: [],
    armedAt: 0,
  };
  v.composer = composer({
    placeholder: 'Ask Claude, or / for a command or skill…',
    onSend: (text) => void api.chatSend(tab, text),
    onStop: () => void api.chatInterrupt(tab),
    onMode: (m) => void api.chatMode(tab, m),
    extra: h('button.composer-pill.ghost', { type: 'button', title: 'Close the chat and go on with the same session in a terminal', onclick: onTerminal }, icon('terminal', 13), 'Terminal'),
  });
  v.el = h('div.term.chat', { 'data-tab': tab }, scroll, h('div.chat-dock', {}, h('div.chat-lane', {}, pending, v.composer.el)));
  host.append(v.el);
  views.set(tab, v);
  void api.chatLog(tab).then((log) => {
    log.events.forEach((ev, i) => apply(v, ev));
    v.next = log.from + log.events.length;
    for (const x of v.early) if (x.n >= v.next) (apply(v, x.ev), (v.next = x.n + 1));
    v.early = [];
    toBottom(v, true);
  });
  return v.el;
}

export function chatEvent(tab: string, ev: ChatEvent, n: number): void {
  const v = views.get(tab);
  if (!v) return;
  if (v.next === null) return void v.early.push({ ev, n });
  if (n < v.next) return;
  v.next = n + 1;
  const near = v.scroll.scrollHeight - v.scroll.scrollTop - v.scroll.clientHeight < 80;
  apply(v, ev);
  toBottom(v, near);
}

export function focusChat(tab: string): void {
  const v = views.get(tab);
  if (!v) return;
  v.composer.focus();
  arm(v);
}

export function disposeChat(tab: string): void {
  views.get(tab)?.el.remove();
  views.delete(tab);
}

export const isChat = (tab: string) => views.has(tab);

/** Where a chat is scrolled to; null: at its end, where new messages keep it. */
export function chatScroll(tab: string): number | null {
  const s = views.get(tab)?.scroll;
  return s && s.scrollHeight - s.scrollTop - s.clientHeight >= 80 ? s.scrollTop : null;
}
export const chatScroller = (tab: string): HTMLElement | null => views.get(tab)?.scroll ?? null;

/** For the e2e tests: what the chat shows, as text. */
export function chatText(tab: string): string {
  const v = views.get(tab);
  return v ? `${v.lane.innerText}\n${v.pending.innerText}` : '';
}

function toBottom(v: ChatView, really: boolean): void {
  if (really) requestAnimationFrame(() => (v.scroll.scrollTop = v.scroll.scrollHeight));
}

function apply(v: ChatView, ev: ChatEvent): void {
  switch (ev.t) {
    case 'init':
      v.commands = ev.commands;
      v.composer.setCommands(ev.commands);
      break;
    case 'user':
      v.lane.append(h('div.msg-user', {}, h('div.bubble', { text: ev.text })));
      break;
    case 'delta': {
      const m = message(v, ev.id);
      m.liveText += ev.text;
      m.live.textContent = m.liveText;
      break;
    }
    case 'assistant': {
      const m = message(v, ev.id);
      m.liveText = '';
      m.live.textContent = '';
      for (const b of ev.blocks) m.el.insertBefore(block(v, b), m.live);
      break;
    }
    case 'tool-result': {
      const row = v.tools.get(ev.toolId);
      if (!row) break;
      row.classList.remove('running');
      row.classList.toggle('failed', ev.error);
      const out = row.querySelector('.tool-out');
      if (out && ev.text.trim()) out.replaceChildren(h('pre', { text: ev.text.length > 4000 ? `${ev.text.slice(0, 4000)}\n…` : ev.text }));
      break;
    }
    case 'permission':
      v.pending.append(permissionCard(v, ev));
      if (v.pending.children.length === 1) arm(v);
      break;
    case 'permission-done': {
      const card = v.pending.querySelector(`[data-req="${ev.req}"]`);
      const focused = card?.contains(document.activeElement);
      card?.remove();
      if (focused) v.composer.focus();
      arm(v);
      break;
    }
    case 'history':
      v.lane.prepend(history(v, ev));
      break;
    case 'busy':
      v.busy = ev.busy;
      v.composer.setBusy(ev.busy);
      v.el.classList.toggle('busy', ev.busy);
      if (ev.busy) {
        v.started = Date.now();
        v.lane.append(h('div.working', {}, h('span.dots', {}, h('i'), h('i'), h('i')), 'Working'));
      } else v.lane.querySelectorAll('.working').forEach((x) => x.remove());
      break;
    case 'result': {
      v.lane.querySelectorAll('.working').forEach((x) => x.remove());
      const s = Math.max(1, Math.round(ev.ms / 1000));
      const took = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
      v.lane.append(h('div.turn-end', { class: ev.ok ? '' : 'bad' }, h('span', { text: ev.ok ? `Worked for ${took}` : `Stopped: ${ev.error ?? 'error'}` })));
      for (const r of v.lane.querySelectorAll('.tool.running')) r.classList.remove('running');
      break;
    }
    case 'turn-files': {
      const ends = v.lane.querySelectorAll('.turn-end');
      const end = ends[ends.length - 1];
      const n = `${ev.files} file${ev.files === 1 ? '' : 's'}`;
      end?.append(h('button.link.small.turn-undo', { text: `Undo ${n}`, title: 'Put the files back as they were before this prompt', onclick: () => void undoDialog(v.tab, ev.id) }));
      break;
    }
    case 'mode':
      v.mode = ev.mode;
      v.composer.setMode(ev.mode);
      break;
    case 'error':
      v.lane.append(h('div.chat-error', { text: ev.text }));
      break;
    case 'exit':
      v.ended = true;
      v.el.classList.add('ended');
      v.pending.replaceChildren();
      v.lane.append(h('div.turn-end.bad', {}, h('span', { text: 'Session ended' })));
      v.composer.input.disabled = true;
      v.composer.input.placeholder = 'This session has ended. Resume it from Open… to go on.';
      break;
  }
}

/** What was said before the session was resumed: the same rows, apart from everything live. */
function history(v: ChatView, ev: Extract<ChatEvent, { t: 'history' }>): HTMLElement {
  const box = h('div.chat-history', {}, ev.earlier ? h('div.chat-note', { text: 'Earlier messages not shown' }) : null);
  const past: ChatView = { ...v, lane: box, msgs: new Map(), tools: new Map(), busy: false };
  for (const e of ev.events) apply(past, e);
  for (const r of box.querySelectorAll('.tool.running')) r.classList.remove('running');
  if (ev.note) box.append(h('div.chat-note', { text: ev.note }));
  box.append(h('div.turn-end', {}, h('span', { text: 'Resumed' })));
  return box;
}

function message(v: ChatView, id: string) {
  let m = v.msgs.get(id);
  if (!m) {
    const live = h('div.live');
    const el = h('div.msg-assistant', { 'data-msg': id }, live);
    v.lane.querySelectorAll('.working').forEach((x) => x.remove());
    v.lane.append(el);
    if (v.busy) v.lane.append(h('div.working', {}, h('span.dots', {}, h('i'), h('i'), h('i')), 'Working'));
    m = { el, live, liveText: '' };
    v.msgs.set(id, m);
  }
  return m;
}

function block(v: ChatView, b: ChatBlock): HTMLElement {
  if (b.type === 'text') {
    const d = h('div.markdown.msg-text');
    d.innerHTML = md(b.text);
    return d;
  }
  if (b.type === 'thinking') return h('details.thought', {}, h('summary', { text: 'Thought' }), h('div.muted.small', { text: b.text }));
  const row = toolRow(v, b);
  v.tools.set(b.id, row);
  return row;
}

/** What a file tool changes, line by line; null when the call says nothing about it. */
function changeRows(tool: string, i: Record<string, unknown>, before: string | null = null): DiffRow[] | null {
  const lines = (text: unknown, kind: 'add' | 'del') => String(text ?? '').split('\n').filter((l, n, a) => l || a.length > 1).map((l): DiffRow => ({ kind, text: l }));
  if (tool === 'NotebookEdit') {
    const cell = i.cell_id ? `cell ${i.cell_id}` : 'a cell';
    const head = (text: string): DiffRow => ({ kind: 'gap', text });
    return i.edit_mode === 'delete' ? [head(`deletes ${cell}`)] : [head(i.edit_mode === 'insert' ? `new cell${i.cell_id ? ` after ${i.cell_id}` : ''}` : `replaces ${cell}`), ...lines(i.new_source, 'add')];
  }
  if (!(tool === 'Edit' || tool === 'MultiEdit' || tool === 'Write') || (i.old_string === undefined && i.content === undefined && !i.edits)) return null;
  if (tool === 'Write' && before !== null) return lineDiff(before, String(i.content ?? ''));
  const edits = (Array.isArray(i.edits) ? i.edits : [{ old_string: i.old_string ?? '', new_string: i.new_string ?? i.content ?? '' }]) as Array<{ old_string: string; new_string: string }>;
  return edits.flatMap((e) => [...lines(e.old_string, 'del'), ...lines(e.new_string, 'add')]);
}

const MARK = { add: '+ ', del: '- ', ctx: '  ', gap: '⋯ ' };

/** The rows as a scrolling box; past `max` the rest waits behind a button. */
export function diffBox(rows: DiffRow[], max = Infinity): HTMLElement {
  const line = (r: DiffRow) => h('div.dl', { class: r.kind === 'add' || r.kind === 'del' ? r.kind : `muted ${r.kind}`, text: MARK[r.kind] + r.text });
  const box = h('div.tool-diff', {}, ...rows.slice(0, max).map(line));
  if (rows.length > max)
    box.append(
      h('button.link.small.diff-more', {
        type: 'button',
        text: `Show all ${rows.length} lines`,
        onclick: (e: MouseEvent) => {
          (e.currentTarget as HTMLElement).remove();
          box.append(...rows.slice(max).map(line));
        },
      }),
    );
  return box;
}

/** One line per tool call; it opens to what was sent and what came back. */
function toolRow(v: ChatView, b: Extract<ChatBlock, { type: 'tool' }>): HTMLElement {
  const i = b.input;
  const [ic, verb, what, mono]: [IconName, string, string, boolean] =
    b.name === 'Bash' ? ['terminal', 'Ran', String(i.description || i.command || ''), !i.description]
    : b.name === 'Edit' || b.name === 'MultiEdit' ? ['pen', 'Edited', base(i.file_path), true]
    : b.name === 'Write' ? ['file', 'Wrote', base(i.file_path), true]
    : b.name === 'Read' ? ['file', 'Read', base(i.file_path), true]
    : b.name === 'Glob' || b.name === 'Grep' ? ['search', 'Searched', String(i.pattern ?? ''), true]
    : b.name === 'WebFetch' ? ['search', 'Fetched', String(i.url ?? ''), true]
    : b.name === 'WebSearch' ? ['search', 'Searched the web for', String(i.query ?? ''), false]
    : b.name === 'Task' || b.name === 'Agent' ? ['chat', 'Agent', String(i.description ?? ''), false]
    : b.name === 'Skill' ? ['spec', 'Skill', String(i.skill ?? i.command ?? ''), true]
    : b.name === 'TodoWrite' ? ['check', 'Updated the plan', '', false]
    : ['chevron', b.name, '', false];
  const detail = h('div.tool-detail');
  const rows = b.name === 'NotebookEdit' ? null : changeRows(b.name, i);
  if (rows) {
    detail.append(
      diffBox(rows),
      h('button.link.small', { text: 'See it in changes', onclick: (e: MouseEvent) => (e.stopPropagation(), v.onOpenChanges()) }),
    );
  } else if (b.name === 'TodoWrite' && Array.isArray(i.todos)) {
    detail.append(h('ul.todos', {}, ...(i.todos as Array<{ content: string; status: string }>).map((t) => h('li', { class: `todo-${t.status}`, text: t.content }))));
  } else if (b.name === 'Bash') detail.append(h('pre.tool-in', { text: `$ ${i.command}` }));
  else detail.append(h('pre.tool-in', { text: JSON.stringify(i, null, 2).slice(0, 3000) }));
  detail.append(h('div.tool-out'));
  const row = h(
    'div.tool.running',
    { 'data-tool': b.id, 'data-name': b.name },
    h('button.tool-head', { type: 'button', onclick: () => row.classList.toggle('open') }, h('span.tool-ic', {}, icon(ic, 13)), h('span.tool-verb', { text: verb }), what ? h(mono ? 'code.tool-what' : 'span.tool-what', { text: what, title: String(i.file_path ?? i.command ?? what) }) : null, h('span.tool-state')),
    detail,
  );
  return row;
}

// ---------- answering by keyboard ----------

function arm(v: ChatView, ms = 500): void {
  v.armedAt = performance.now() + ms;
}
window.addEventListener('focus', () => views.forEach((v) => arm(v)));

/** The card's first answer keys: Ctrl+Enter, Ctrl+Backspace, Ctrl+Shift+Enter; a question's digits and Enter. */
function onKey(e: KeyboardEvent): void {
  if (e.altKey || e.metaKey || e.isComposing || $('modal-root').childElementCount) return;
  const v = [...views.values()].find((x) => x.el.checkVisibility({ visibilityProperty: true }));
  if (!v) return;
  const at = document.activeElement as HTMLElement | null;
  const field = at?.closest<HTMLInputElement>('input, textarea, select, [contenteditable]');
  if (field && !v.el.contains(field)) return;
  const swallow = () => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const card = v.pending.firstElementChild as HTMLElement | null;
  const inComposer = at === v.composer.input;
  const empty = !v.composer.input.value.trim() && ![...v.pending.querySelectorAll<HTMLInputElement>('.perm-note')].some((n) => n.value.trim());
  const ctrlEnter = e.ctrlKey && e.key === 'Enter';
  // Enter in an empty composer stops Claude: an allow that came twice, or too early, must not.
  if (ctrlEnter && inComposer && !v.composer.input.value.trim()) swallow();
  if (!card || !empty) return;
  const ready = !e.repeat && performance.now() >= v.armedAt;
  const act = ctrlEnter ? (e.shiftKey ? 'always' : 'allow') : e.ctrlKey && !e.shiftKey && e.key === 'Backspace' ? 'deny' : null;
  if (act) {
    swallow();
    const btn = card.querySelector<HTMLButtonElement>(`[data-act="${act}"]`);
    if (!ready || !btn || btn.disabled) return;
    if (act === 'allow' && card.classList.contains('careful') && at !== btn) {
      btn.focus();
      arm(v, 300);
    } else btn.click();
    return;
  }
  // A held Enter must not press the button it just reached.
  if (at?.tagName === 'BUTTON' && card.contains(at)) {
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) swallow();
    return;
  }
  if (!card.classList.contains('ask-card') || e.ctrlKey || e.shiftKey || (field && !inComposer)) return;
  if (e.key === 'Enter') {
    swallow();
    if (ready) card.dispatchEvent(new Event('ask-enter'));
  } else if (/^[1-9]$/.test(e.key) && ready) {
    const opt = card.querySelectorAll<HTMLButtonElement>('.ask-q.current .ask-opt')[Number(e.key) - 1];
    if (!opt) return;
    swallow();
    opt.click();
  }
}
document.addEventListener('keydown', onKey, true);

const kbd = (text: string) => h('kbd', { text });

function permissionCard(v: ChatView, ev: ChatPermission): HTMLElement {
  const answer = (decision: 'allow' | 'deny' | 'always', extra: { message?: string; answers?: Record<string, string> } = {}) => void api.chatAnswer(v.tab, ev.req, { decision, ...extra });
  const i = ev.input;
  // A question from Claude: its options, then one answer for all.
  if (ev.tool === 'AskUserQuestion' && Array.isArray(i.questions)) {
    const qs = i.questions as Array<{ question: string; header?: string; options: Array<{ label: string; description?: string }>; multiSelect?: boolean }>;
    const chosen = new Map<string, Set<string>>();
    const ok = h('button.primary', { 'data-act': 'allow', disabled: true, onclick: () => answer('allow', { answers: Object.fromEntries([...chosen].map(([q, s]) => [q, [...s].join(', ')])) }) }, 'Answer', kbd('↵')) as HTMLButtonElement;
    // The digits pick for one question at a time: the first that has no answer yet.
    const open = () => qs.findIndex((x) => !chosen.get(x.question)?.size);
    const current = (n: number) => card.querySelectorAll('.ask-q').forEach((el, k) => el.classList.toggle('current', k === n));
    const card = h(
      'div.ask-card',
      {
        'data-req': ev.req,
        'onask-enter': () => {
          if (!ok.disabled) ok.click();
          else current(open());
        },
      },
      ...qs.map((q) =>
        h('div.ask-q', {},
          h('div.ask-title', {}, q.header ? h('span.tag', { text: q.header }) : null, h('strong', { text: q.question })),
          h('div.ask-opts', {},
            ...q.options.map((opt, n) =>
              h('button.ask-opt', {
                type: 'button',
                title: opt.description ?? '',
                onclick: (e: MouseEvent) => {
                  const set = chosen.get(q.question) ?? new Set<string>();
                  if (!q.multiSelect) set.clear();
                  if (set.has(opt.label)) set.delete(opt.label);
                  else set.add(opt.label);
                  chosen.set(q.question, set);
                  const box = (e.currentTarget as HTMLElement).parentElement!;
                  for (const b of box.children) b.classList.toggle('on', set.has((b as HTMLElement).dataset.label ?? ''));
                  ok.disabled = open() >= 0;
                  current(q.multiSelect || open() < 0 ? qs.indexOf(q) : open());
                },
                'data-label': opt.label,
              }, h('span', { text: opt.label }, n < 9 ? kbd(String(n + 1)) : null), opt.description ? h('span.muted.small', { text: opt.description }) : null),
            ),
          ),
        ),
      ),
      h('div.ask-actions', {}, h('button', { 'data-act': 'deny', onclick: () => answer('deny', { message: 'The user skipped the question.' }) }, 'Skip', kbd('Ctrl ⌫')), ok),
    );
    current(0);
    return card;
  }
  const plan = ev.tool === 'ExitPlanMode' && typeof i.plan === 'string';
  const always = ev.canAlways && !plan;
  const runs = ev.tool === 'Bash' || ev.tool === 'PowerShell';
  const rows = changeRows(ev.tool, i, ev.overwrites?.text ?? null);
  const what =
    runs ? h('pre.perm-cmd', { text: String(i.command ?? '') })
    : rows ? changeView(ev, rows)
    : plan ? (() => {
        const d = h('div.markdown.perm-plan');
        d.innerHTML = md(String(i.plan));
        return d;
      })()
    : i.file_path ? h('code.perm-file', { text: String(i.file_path) })
    : h('pre.perm-cmd', { text: JSON.stringify(i, null, 2).slice(0, 1500) });
  const note = h('input.perm-note', { type: 'text', placeholder: plan ? 'What should change in the plan?' : 'Or tell Claude what to do instead…' }) as HTMLInputElement;
  note.addEventListener('keydown', (e) => e.key === 'Enter' && note.value.trim() && answer('deny', { message: note.value.trim() }));
  return h(
    'div.perm-card',
    { 'data-req': ev.req, class: `${ev.risk.length ? 'risky' : ''} ${ev.careful ? 'careful' : ''}` },
    h('div.perm-head', {}, h('span.dot.s-needs-input'), h('strong', { text: plan ? 'Claude has a plan' : `Claude wants to ${runs ? 'run a command' : rows ? 'change a file' : `use ${ev.tool}`}` }), ev.reason ? h('span.muted.small', { text: ev.reason }) : null),
    ev.risk.length ? h('div.perm-risk', { role: 'alert' }, h('strong', { text: 'Look twice' }), h('ul', {}, ...ev.risk.map((r) => h('li', { text: r })))) : null,
    what,
    h('div.perm-actions', {},
      note,
      h('button', { 'data-act': 'deny', onclick: () => answer('deny', { message: note.value.trim() || undefined }) }, plan ? 'Keep planning' : 'Deny', kbd('Ctrl ⌫')),
      always ? h('button', { 'data-act': 'always', title: 'Allow this and save the rule below, so it is not asked again', onclick: () => answer('always') }, 'Always allow', kbd('Ctrl ⇧ ↵')) : null,
      h('button.primary', { 'data-act': 'allow', onclick: () => answer('allow') }, plan ? 'Approve plan' : 'Allow', kbd(ev.careful ? 'Ctrl ↵ ↵' : 'Ctrl ↵')),
    ),
    always ? h('div.perm-always', {}, h('span', { text: 'Always allow saves:' }), h('ul', {}, ...ev.always.map((r) => h('li', {}, r.text, r.rule ? h('code', { text: r.rule }) : null, h('span.perm-place', { text: r.place }))))) : null,
  );
}

/** The file and what changes in it, so nothing is approved blind. */
function changeView(ev: ChatPermission, rows: DiffRow[]): HTMLElement {
  const n = (k: DiffRow['kind']) => rows.filter((r) => r.kind === k).length;
  const how =
    ev.overwrites ? `Overwrites the file that is there${ev.overwrites.text === null ? '; too big or not text, so no comparison' : ''}`
    : ev.tool === 'Write' ? 'New file'
    : ev.input.replace_all ? 'Every match in the file'
    : '';
  return h('div.perm-change', {},
    h('div.perm-path', {}, h('code.perm-file', { text: String(ev.input.file_path ?? ev.input.notebook_path ?? '') }), h('span.spacer'), h('span.muted.small', { class: ev.overwrites ? 'warn' : '', text: how }), h('span.small.perm-count', { text: `+${n('add')} −${n('del')}` })),
    rows.length ? diffBox(rows, 80) : h('div.muted.small', { text: 'An empty file' }),
  );
}
