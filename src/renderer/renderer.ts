import type { MainEvent, TabInfo } from '../shared/api';
import { doneLabel } from '../core/flow';
import { actions } from './actions';
import { folderPicker, newSpecDialog, openDialog, settingsDialog } from './dialogs';
import { $, api, h } from './dom';
import { allSessions, entries, selectedItem, sessionsOf, type SessionEntry } from './entries';
import { closeSessionEntry, docsChanged, expand, markCurrent, renderExplorer, setLast } from './explorer';
import { palette } from './palette';
import { CHANGES, Pane, scrollBack, type PanePlace } from './pane';
import { initMarrow, setMarrow, swapWhenQuiet, takePlace } from './marrow';
import { fillIcons, icon } from './icons';
import { initReminders } from './reminders';
import { cardOf, itemOfTab, noteFocus, sessionOfTab, state } from './state';
import { createTerm, disposeTerm, dropEarly, refitAll, replayTerm, showTerm, termExited, termOptions, termSize, termText, writeTerm } from './terminals';
import { chatEvent, chatScroll, chatScroller, chatText, composer, createChat, disposeChat, focusChat, isChat } from './chat';
import { initShortcuts } from './shortcuts';
import { confirmBox, toast } from './ui';
import { dropTabDraft, moveTabDrafts, pruneDrafts, restoreChatDraft } from './drafts';
import { initFind } from './find';
import { confirmExit, errorToast, initShell, zoomed } from './shell';
import { initUsage, setLimits } from './usage';

/**
 * IDE-1, CHAT-2: left the explorer (specs and sessions by what they need from me). In the middle
 * the selected spec's glance, then its conversation (a chat, or a terminal) and, on the right, the
 * review panel: its artifacts and its changes as tabs, as t3code shows the diff next to the chat.
 * A session without a spec gets the whole middle.
 */

const center = $('center');
const termsHost = $('terms');
const toolhead = $('toolhead');
const glance = $('glance');
const pane = new Pane(glance, $('doctabs'), () => {
  if (state.sel?.kind === 'item') markCurrent(state.sel.id, pane.current(), pane.docList());
});
$('pane-host').append(pane.el);

// ---------- terminals ----------

function addTab(info: TabInfo): void {
  if (state.tabs.has(info.tab)) return;
  state.tabs.set(info.tab, { info, kind: info.kind, exited: false });
  state.order.push(info.tab);
  if (info.ui === 'chat') {
    const el = createChat(
      info.tab,
      termsHost,
      () => {
        const item = itemOfTab(info.tab);
        if (item) actions.openArtifact(item, CHANGES);
      },
      () => void toTerminal(info.tab),
    );
    restoreChatDraft(el);
  } else createTerm(info.tab, termsHost);
}

/** CHAT-1: the same session, on in a terminal. */
async function toTerminal(tab: string): Promise<void> {
  const ok = await confirmBox('Continue in a terminal?', 'The chat closes and the same session resumes in a terminal, with its history.', 'Open terminal');
  if (!ok) return;
  const info = await api.chatToTerminal(tab);
  removeTab(tab);
  await opened(info);
}

function removeTab(id: string): void {
  const i = state.order.indexOf(id);
  if (i === -1) return;
  state.order.splice(i, 1);
  state.tabs.delete(id);
  disposeTerm(id);
  disposeChat(id);
  dropTabDraft(id);
  if (state.view === id) state.view = null;
  for (const [k, v] of state.lastTab) if (v === id) state.lastTab.delete(k);
  if (state.sel?.kind === 'loose' && state.sel.key === id) state.sel = null;
  render();
}

/** Shows one terminal (or none) in the tool window. */
function showView(tab: string | null): void {
  state.view = tab;
  showTerm(tab && !isChat(tab) ? tab : '');
  for (const el of termsHost.querySelectorAll<HTMLElement>('.chat')) el.classList.toggle('hidden', el.dataset.tab !== tab);
  if (tab && isChat(tab)) requestAnimationFrame(() => focusChat(tab));
  if (tab) {
    const s = sessionOfTab(tab);
    if (s) noteFocus(s.session.id);
  }
}

// ---------- selection ----------

function select(sel: typeof state.sel): void {
  state.sel = sel;
  if (sel?.kind === 'item') {
    expand(sel.id);
    const own = sessionsOf(sel.id).filter((s) => s.tab);
    const last = state.lastTab.get(sel.id);
    const tab = own.find((s) => s.tab === last)?.tab ?? own.find((s) => s.status === 'needs-input')?.tab ?? own[0]?.tab ?? null;
    showView(tab);
    void pane.show(sel.id);
  } else if (sel?.kind === 'loose') {
    void pane.show(null);
    const s = allSessions().find((x) => x.key === sel.key);
    showView(s?.tab ?? null);
  } else {
    void pane.show(null);
    showView(null);
  }
  render();
  requestAnimationFrame(refitAll);
}

async function showSession(s: SessionEntry): Promise<void> {
  if (!s.tab) {
    // SES-3: a session started outside Marrow can be resumed here.
    const ok = await confirmBox('Session outside Marrow', `“${s.name}” runs outside Marrow. Resume it in Marrow?`, 'Resume in Marrow');
    if (ok) await opened(await api.resume(s.session!.id));
    return;
  }
  if (s.item) {
    state.lastTab.set(s.item, s.tab);
    toolOpen(true);
    if (state.sel?.kind !== 'item' || state.sel.id !== s.item) select({ kind: 'item', id: s.item });
    showView(s.tab);
    render();
  } else select({ kind: 'loose', key: s.tab });
}

/** A tab Marrow opened: show it where it belongs. */
async function opened(info: TabInfo | null): Promise<void> {
  if (!info) return;
  addTab(info);
  const item = itemOfTab(info.tab);
  // A spec that just came back (resume, new) may not be on the last board yet.
  if (item && !cardOf(item)) state.board = await api.board();
  if (item) {
    state.lastTab.set(item, info.tab);
    toolOpen(true);
    if (state.sel?.kind !== 'item' || state.sel.id !== item) select({ kind: 'item', id: item });
    showView(info.tab);
    render();
  } else select({ kind: 'loose', key: info.tab });
}

async function newSession(item: string): Promise<void> {
  const it = cardOf(item);
  if (!it) return;
  await opened(await api.openClaude({ cwd: it.folder, item }));
}

actions.select = select;
actions.closed = removeTab;
actions.showSession = (s) => void showSession(s);
actions.opened = (info) => void opened(info);
actions.newSession = (item) => void newSession(item);
actions.openArtifact = (item, key) => {
  if (state.sel?.kind !== 'item' || state.sel.id !== item) {
    select({ kind: 'item', id: item });
    void pane.show(item).then(() => pane.openArtifact(key));
    return;
  }
  void pane.openArtifact(key);
};
actions.openArtifactAt = (item, rel, line) => {
  if (!reviewOpen) toggleReview(true);
  if (state.sel?.kind !== 'item' || state.sel.id !== item) select({ kind: 'item', id: item });
  void pane.show(item).then(() => pane.openDocAt(rel, line));
};
actions.refreshBoard = async () => {
  state.board = await api.board();
  render();
};

// ---------- the sessions tool window ----------

let toolMin = localStorage.getItem('marrow.toolMin') === '1';
function toolOpen(open: boolean): void {
  toolMin = !open;
  localStorage.setItem('marrow.toolMin', toolMin ? '1' : '0');
}
let reviewOpen = localStorage.getItem('marrow.reviewOpen') !== '0';
function toggleReview(open = !reviewOpen): void {
  reviewOpen = open;
  localStorage.setItem('marrow.reviewOpen', open ? '1' : '0');
  if (open && toolMin) toolOpen(true);
  render();
  requestAnimationFrame(refitAll);
}
const savedR = Number(localStorage.getItem('marrow.reviewW'));
if (savedR > 200) center.style.setProperty('--review-w', `${savedR}px`);
// The review panel's left edge drags its width (t3code's right panel).
const reviewGrip = h('div.review-grip', { title: 'Drag to resize · double-click to reset' });
$('pane-host').append(reviewGrip);
reviewGrip.addEventListener('mousedown', (e) => {
  e.preventDefault();
  document.body.classList.add('resizing');
  const move = (ev: MouseEvent) => {
    const r = center.getBoundingClientRect();
    const w = Math.min(Math.max(r.right - ev.clientX, 280), r.width - 320);
    center.style.setProperty('--review-w', `${w}px`);
    localStorage.setItem('marrow.reviewW', String(Math.round(w)));
  };
  const up = () => {
    document.body.classList.remove('resizing');
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    refitAll();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
});
reviewGrip.addEventListener('dblclick', () => {
  center.style.removeProperty('--review-w');
  localStorage.removeItem('marrow.reviewW');
  refitAll();
});

function renderToolhead(): void {
  const it = selectedItem();
  if (!it) {
    toolhead.replaceChildren();
    return;
  }
  const list = sessionsOf(it.id);
  toolhead.replaceChildren(
    h('span.tool-title', {}, icon('chat', 13), `Sessions`),
    ...list.map((s) =>
      h(
        'div.stab',
        { class: s.tab && s.tab === state.view ? 'active' : '', 'data-session': s.key, title: `${s.name}\n${s.cwd}`, onclick: () => void showSession(s), onauxclick: (e: MouseEvent) => e.button === 1 && void closeSessionEntry(s) },
        h('span.dot', { class: `s-${s.status}` }),
        s.tab && !isChat(s.tab) ? icon(s.kind === 'shell' ? 'terminal' : 'terminal', 12) : null,
        h('span.stab-name', { text: s.name }),
        s.tab ? h('button.stab-x', { title: 'Close session', 'aria-label': 'Close session', onclick: (e: MouseEvent) => (e.stopPropagation(), void closeSessionEntry(s)) }, icon('x', 12)) : h('span.tag', { text: 'outside' }),
      ),
    ),
    h('button.stab-add', { 'aria-label': 'New session', title: `New Claude session for ${it.key} (Ctrl+T)`, onclick: () => void newSession(it.id) }, icon('plus', 14)),
    h('span.spacer'),
    h('button.tool-toggle', { title: 'Show or hide the conversation (Ctrl+J)', onclick: () => (toolOpen(toolMin), toolMin && !reviewOpen ? toggleReview(true) : render(), requestAnimationFrame(refitAll)) }, toolMin ? 'show' : 'hide'),
  );
}

// ---------- a spec without a session: its first prompt (t3code's draft) ----------

let draftFor = '';
function renderDraft(it: NonNullable<ReturnType<typeof selectedItem>>): void {
  const host = termsHost.querySelector<HTMLElement>('.draft');
  if (draftFor === it.id && host) return;
  host?.remove();
  draftFor = it.id;
  const start = async (prompt: string) => {
    draftFor = '';
    await opened(await api.openClaude({ cwd: it.folder, item: it.id, prompt }));
  };
  const c = composer({ draftKey: `spec.${it.id}`, placeholder: `What should Claude do for ${it.key}? / for a command or skill…`, commands: ['spec', 'build', 'continue', 'handoff', 'review', 'debrief', 'validate', 'testplan', 'reproduce', 'open-pr'], onSend: (t) => void start(t) });
  const n = it.next;
  const sugg = [
    n && (n.kind === 'skill' || n.kind === 'prompt') ? { label: n.kind === 'skill' ? n.command : 'Start the work', text: n.command } : null,
    it.hasHandoff ? { label: `/continue ${it.key}`, text: `/continue ${it.key}` } : null,
  ].filter((x): x is { label: string; text: string } => !!x);
  termsHost.append(
    h(
      'div.draft',
      {},
      h(
        'div.chat-lane.draft-box',
        {},
        h('div.draft-hero', {}, h('span.key', { text: it.key }), h('h2', { text: it.title })),
        h('p.muted', { text: 'Nothing runs yet. Write the first prompt, or pick the next step.' }),
        sugg.length
          ? h('div.draft-sugg', {}, ...sugg.map((x) => h('button.chip-btn', { title: x.text, onclick: () => ((c.input.value = x.text), c.input.dispatchEvent(new Event('input')), c.focus()) }, icon('play', 10), x.label)))
          : null,
        c.el,
      ),
    ),
  );
}

// ---------- glance and welcome for a session without a spec ----------

function renderLoose(s: SessionEntry): void {
  const word = s.status === 'needs-input' ? 'Asks you something' : s.status === 'working' || s.status === 'starting' ? 'Working' : s.status === 'ended' ? 'Ended' : s.kind === 'shell' ? 'Shell' : s.tab ? 'Waits for you' : 'Runs outside Marrow';
  const turn = async () => {
    if (!s.session) return;
    const r = await api.intake({ text: '', title: s.name, repo: s.cwd, gitignore: true });
    if (!r.ok || !r.item) {
      toast(r.error ?? 'Could not make a spec from this session.');
      return;
    }
    await api.attach(s.session.id, r.item);
    expand(r.item);
    await actions.refreshBoard();
    select({ kind: 'item', id: r.item });
    toast(`${r.key} made from the session. The session belongs to it now.`);
  };
  glance.replaceChildren(
    h(
      'section.ov-now.loose-now',
      { 'data-tone': s.status === 'needs-input' ? 'you' : s.status === 'working' ? 'agent' : 'idle' },
      h(
        'div.ov-now-head',
        {},
        h('span.loose-ic', {}, icon(s.kind === 'shell' ? 'terminal' : 'chat', 16)),
        h('strong.ov-headline', { text: word }),
        h('span.muted.small', { text: `${s.kind === 'shell' ? 'shell' : 'session'} without a spec`, title: s.cwd }),
        h('span.spacer'),
        h(
          'span.next-actions',
          {},
          s.kind === 'claude' && s.session ? h('button.mini', { text: 'Turn into a spec', title: 'Make a spec in this folder; the session and its history belong to it', onclick: () => void turn() }) : null,
          !s.tab && s.session ? h('button.mini.primary', { text: 'Resume in Marrow', onclick: () => void showSession(s) }) : null,
          s.tab ? h('button.mini', { text: 'Close', onclick: () => void closeSessionEntry(s) }) : null,
        ),
      ),
    ),
  );
}

function renderWelcome(): void {
  $('welcome').replaceChildren(
    h(
      'div.welcome-box',
      {},
      h('img.welcome-mark', { src: 'logo.svg', alt: '' }),
      h('h2', { text: 'Pick a spec or a session on the left' }),
      h('p.muted', { text: 'Input holds what asks you something or waits for you. Working and parked stay on the quiet line below it.' }),
      h(
        'div.empty-actions',
        {},
        h('button.primary', { onclick: () => newSpecDialog() }, icon('pen', 14), 'New spec'),
        h('button', { onclick: () => void openDialog() }, icon('folder', 14), 'Open…'),
        h('button', { onclick: () => folderPicker('claude') }, icon('chat', 14), 'Session'),
      ),
      h(
        'dl.welcome-keys',
        {},
        ...([['Search everything', 'Ctrl K'], ['New spec', 'Ctrl Shift N'], ['New session', 'Ctrl T'], ['Show or hide sessions', 'Ctrl J'], ['Show or hide the sidebar', 'Ctrl B'], ['Find in an artifact or chat', 'Ctrl F'], ['Next in Input', 'Ctrl Tab']] as const).flatMap(([what, key]) => [h('dt', { text: what }), h('dd', {}, h('kbd', { text: key }))]),
      ),
    ),
  );
}

// ---------- the rest of the chrome ----------

const looseSel = () => (state.sel?.kind === 'loose' ? allSessions().find((s) => s.key === (state.sel as { key: string }).key) : undefined);

/** t3code's breadcrumb: the folder, muted, then a slash, then what is open. The full path is the tooltip. */
const crumbFolder = (path: string) => [h('span.crumb-folder', { text: path.split(/[\\/]/).filter(Boolean).pop() ?? path, title: path }), h('span.crumb-sep', { text: '/' })];

function renderCrumb(): void {
  const it = selectedItem();
  const loose = looseSel();
  $('crumb').replaceChildren(
    ...(it
      ? [...crumbFolder(it.worktree ?? it.repo), h('span.key', { text: it.key }), h('span.crumb-title', { text: it.title }), it.branch ? h('span.crumb-branch', { title: `${it.folder}${it.worktree ? '\nown worktree' : ''}` }, icon('branch', 12), it.branch) : null]
      : loose
        ? [...crumbFolder(loose.cwd), h('span.key.loose', {}, icon(loose.kind === 'shell' ? 'terminal' : 'chat', 13)), h('span.crumb-title', { text: loose.name })]
        : []
    ).filter((x): x is HTMLElement => x !== null),
  );
}

function render(): void {
  if (state.sel?.kind === 'item' && !selectedItem()) state.sel = null;
  if (state.sel?.kind === 'loose' && !looseSel()) state.sel = null;
  const it = selectedItem();
  const loose = looseSel();
  center.className = `center ${it ? 'mode-item' : loose ? 'mode-loose' : 'mode-empty'}${toolMin ? ' tool-min' : ''}${reviewOpen ? '' : ' no-review'}${it && state.view === null ? ' no-term' : ''}`;
  const noSession = !!it && state.view === null && sessionsOf(it.id).length === 0;
  center.classList.toggle('drafting', noSession);
  if (noSession) renderDraft(it!);
  else {
    termsHost.querySelector('.draft')?.remove();
    draftFor = '';
  }
  if (loose) renderLoose(loose);
  if (!it && !loose) {
    glance.replaceChildren();
    renderWelcome();
  }
  if (it && state.view === null) {
    const ss = sessionsOf(it.id);
    termsHost.dataset.empty = !ss.length
      ? ''
      : ss.every((s) => !s.tab)
        ? `${ss.length === 1 ? `“${ss[0].name}” runs` : `${ss.length} sessions run`} outside Marrow, in another window. Click it above to resume it here.`
        : 'Pick a session above.';
  }
  renderToolhead();
  renderExplorer();
  renderCrumb();
}

// ---------- sidebar width and collapse (t3code) ----------

const ide = document.querySelector<HTMLElement>('.ide')!;
const EX_DEFAULT = 300;
const exWidth = (w: number) => Math.min(Math.max(Math.round(w), 220), 520);
const savedW = Number(localStorage.getItem('marrow.explorerW'));
if (savedW) ide.style.setProperty('--explorer-w', `${exWidth(savedW)}px`);
if (localStorage.getItem('marrow.explorerHidden') === '1') ide.classList.add('ex-hidden');
const rail = h('div.ex-rail', { title: 'Drag to resize · double-click to reset' });
$('explorer').append(rail);
rail.addEventListener('mousedown', (e) => {
  e.preventDefault();
  document.body.classList.add('resizing');
  const move = (ev: MouseEvent) => {
    const w = exWidth(ev.clientX);
    ide.style.setProperty('--explorer-w', `${w}px`);
    localStorage.setItem('marrow.explorerW', String(w));
  };
  const up = () => {
    document.body.classList.remove('resizing');
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    refitAll();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
});
rail.addEventListener('dblclick', () => {
  ide.style.setProperty('--explorer-w', `${EX_DEFAULT}px`);
  localStorage.removeItem('marrow.explorerW');
  refitAll();
});
function toggleExplorer(): void {
  const hidden = ide.classList.toggle('ex-hidden');
  localStorage.setItem('marrow.explorerHidden', hidden ? '1' : '0');
  requestAnimationFrame(refitAll);
}
$('toggle-explorer').addEventListener('click', toggleExplorer);
$('toggle-review').addEventListener('click', () => toggleReview());

// ---------- top bar and keys ----------

$('new-spec').addEventListener('click', () => newSpecDialog());
$('open-spec').addEventListener('click', () => void openDialog());
$('new-claude').addEventListener('click', () => folderPicker('claude'));
$('new-shell').addEventListener('click', () => folderPicker('shell'));
$('search').addEventListener('click', () => palette(pane));
$('open-settings').addEventListener('click', () => void settingsDialog());
window.addEventListener('resize', () => refitAll());

window.addEventListener('keydown', (e) => {
  if (!e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  const inTerm = (document.activeElement as HTMLElement | null)?.closest('.term:not(.chat)');
  if (k === 'k' && !inTerm) palette(pane);
  else if (k === 't' && !e.shiftKey) {
    const it = selectedItem();
    if (it) void newSession(it.id);
    else folderPicker('claude');
  } else if (k === 't' && e.shiftKey) folderPicker('shell');
  else if (k === 'n' && e.shiftKey) newSpecDialog();
  else if (k === 'b' && !inTerm) toggleExplorer();
  else if (k === 'd' && !inTerm) toggleReview();
  else if (k === 'j') {
    toolOpen(toolMin);
    if (toolMin && !reviewOpen) reviewOpen = true;
    render();
    requestAnimationFrame(refitAll);
  } else if (k === 'w' && state.view) {
    const s = allSessions().find((x) => x.tab === state.view);
    if (s) void closeSessionEntry(s);
  } else if (k === 'tab') {
    // Through Input, like Ctrl+Tab through editor tabs.
    const list = entries().filter((x) => x.state !== 'working');
    if (list.length === 0) return;
    const cur = list.findIndex((x) => (x.kind === 'item' ? state.sel?.kind === 'item' && state.sel.id === x.id : state.sel?.kind === 'loose' && state.sel.key === x.id));
    const n = list[(cur + (e.shiftKey ? list.length - 1 : 1) + list.length) % list.length];
    select(n.kind === 'item' ? { kind: 'item', id: n.id } : { kind: 'loose', key: n.id });
  } else return;
  e.preventDefault();
});

// ---------- events from main ----------

api.on((e: MainEvent) => {
  switch (e.kind) {
    case 'board': {
      state.board = e.board;
      moveTabDrafts();
      if (state.sel?.kind === 'item') void pane.syncPhase();
      render();
      break;
    }
    case 'pty-data':
      writeTerm(e.tab, e.data);
      break;
    case 'chat':
      chatEvent(e.tab, e.ev, e.n);
      break;
    case 'pty-exit': {
      const t = state.tabs.get(e.tab);
      if (t) {
        t.exited = true;
        termExited(e.tab, e.code);
        render();
      }
      break;
    }
    case 'tab-opened':
      addTab(e.info);
      if (e.focus) void opened(e.info);
      else render();
      break;
    case 'focus-tab': {
      const s = allSessions().find((x) => x.tab === e.tab);
      if (s) void showSession(s);
      break;
    }
    case 'doc':
      docsChanged(e.item);
      void pane.onDocEvent(e.item, e.rel);
      break;
    case 'diff-changed':
      void pane.onDiffChanged(e.item);
      break;
    case 'step-ended': {
      // Closing a session offers the next move (spec ok, or done), only for the step the session
      // was started in. A session from an earlier step (or none) says nothing about this one.
      const card = cardOf(e.item);
      if (!card || !card.phase || card.phase === 'done') break;
      if (e.phase !== card.phase) break;
      const name = e.name.length > 40 ? `${e.name.slice(0, 39)}…` : e.name;
      toast(`Session “${name}” closed. ${card.key}: ${doneLabel(card.phase)}?`, [
        {
          label: doneLabel(card.phase),
          primary: true,
          run: async () => {
            await api.phaseDone(card.id);
          },
        },
        { label: 'Not yet', run: () => {} },
      ], 20000);
      break;
    }
    case 'commit-proposed': {
      // A step left code uncommitted: review it as one commit, the smallest step to the next working version.
      const card = cardOf(e.item);
      if (!card) break;
      toast(`${card.key}: ${e.files} file${e.files === 1 ? '' : 's'} changed. Commit proposed, review the diff.`, [
        { label: 'Review', primary: true, run: () => actions.openArtifact(e.item, CHANGES) },
        { label: 'Later', run: () => {} },
      ], 20000);
      break;
    }
    case 'toast':
      toast(e.text);
      break;
    case 'last-sessions':
      setLast(e.list);
      break;
    case 'limits':
      setLimits(e.view);
      break;
    case 'confirm-exit':
      void confirmExit(e.text);
      break;
    case 'error':
      errorToast(e.text, e.note);
      break;
    case 'marrow':
      setMarrow(e.view);
      break;
    case 'swap':
      swapWhenQuiet(place);
      break;
    case 'zoom':
      zoomed(e.factor);
      break;
  }
});

// ---------- a new page in place of this one (LIVE-3) ----------

interface Place {
  sel: typeof state.sel;
  view: string | null;
  lastTab: Array<[string, string]>;
  focusOrder: string[];
  pane: PanePlace | null;
  chat: number | null;
  /** The caret in the shown chat's composer. */
  caret: [number, number] | null;
}

const composerOf = (tab: string | null) => (tab ? termsHost.querySelector<HTMLTextAreaElement>(`.chat[data-tab="${CSS.escape(tab)}"] .composer-input`) : null);

function place(): Place {
  const input = composerOf(state.view);
  return {
    sel: state.sel,
    view: state.view,
    lastTab: [...state.lastTab],
    focusOrder: state.focusOrder,
    pane: pane.place(),
    chat: state.view ? chatScroll(state.view) : null,
    caret: input && document.activeElement === input ? [input.selectionStart, input.selectionEnd] : null,
  };
}

async function putBack(p: Place): Promise<void> {
  for (const [item, tab] of p.lastTab) if (state.tabs.has(tab)) state.lastTab.set(item, tab);
  state.focusOrder = p.focusOrder;
  // The pane first, on its own: selecting the spec then finds it there and leaves it alone.
  if (p.sel?.kind === 'item' && cardOf(p.sel.id)) await pane.show(p.sel.id);
  select(p.sel);
  if (p.view && state.tabs.has(p.view) && state.view !== p.view) {
    showView(p.view);
    render();
  }
  if (p.pane) await pane.putBack(p.pane);
  const scroller = p.view && p.chat !== null ? chatScroller(p.view) : null;
  // The chat goes to its end once it has loaded; after that, back to where I read.
  if (scroller) setTimeout(() => scrollBack(scroller, p.chat!), 300);
  const input = p.caret && composerOf(state.view);
  if (input) requestAnimationFrame(() => requestAnimationFrame(() => (input.focus(), input.setSelectionRange(...p.caret!))));
}

fillIcons();
initReminders(() => renderExplorer());
initShortcuts();
initShell();
initFind();
initMarrow();
pruneDrafts();
void initUsage();

void (async () => {
  state.wipLimit = (await api.settings()).wipLimit ?? 3;
  state.board = await api.board();
  setLast(await api.lastSessions());
  for (const t of await api.tabs()) {
    dropEarly(t.tab);
    addTab(t);
    if (t.ui !== 'chat') void replayTerm(t.tab);
  }
  const before = takePlace<Place>();
  if (before) {
    await putBack(before);
    api.windowUp();
    return;
  }
  // Start where it needs me: the first spec that asks; else nothing selected.
  const first = entries().find((x) => x.state === 'asks' && x.kind === 'item');
  if (first) select({ kind: 'item', id: first.id });
  else render();
  api.windowUp();
})();

// For the e2e tests: a read-only window into the UI state.
(window as unknown as { __cockpit: unknown }).__cockpit = { state, termText: (t: string) => (isChat(t) ? chatText(t) : termText(t)), termSize, termOptions, pane };
