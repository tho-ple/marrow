import type { MainEvent, TabInfo } from '../shared/api';
import { doneLabel } from '../core/flow';
import { actions } from './actions';
import { renderBoard } from './board';
import { archiveDialog, detailDialog, folderPicker, intakeDialog, settingsDialog } from './dialogs';
import { $, api, dot, h } from './dom';
import { Pane } from './pane';
import { cardOf, itemOfTab, noteFocus, sessionOfTab, state } from './state';
import { createTerm, disposeTerm, refitAll, showTerm, termExited, termOptions, termSize, termText, writeTerm } from './terminals';
import { confirmBox, toast } from './ui';
import { initUsage, setLimits } from './usage';

const tabstrip = $('tabstrip');
const boardView = $('board-view');
const workView = $('work-view');
const termsHost = $('terms');
const splitter = $('splitter');
const pane = new Pane();
workView.append(pane.el);

// ---------- tabs ----------

function renderTabs(): void {
  const boardTab = h(
    'button.tab.board-tab',
    { class: state.view === 'board' ? 'active' : '', onclick: () => activate('board'), title: 'Board (Ctrl+B)' },
    'Board',
    state.board.needsMe > 0 ? h('span.badge', { text: String(state.board.needsMe), title: 'need me' }) : null,
  );
  const tabs = state.order.map((id) => {
    const t = state.tabs.get(id)!;
    const s = sessionOfTab(id);
    const status = t.exited ? 'ended' : t.kind === 'claude' ? (s?.session.status ?? 'starting') : null;
    const title = t.kind === 'claude' && s ? s.session.name : t.info.title;
    const key = itemOfTab(id) ? cardOf(itemOfTab(id)!)?.key : null;
    return h(
      'div.tab',
      { class: `${state.view === id ? 'active' : ''} k-${t.kind}`, 'data-tab': id, title: `${title}\n${t.info.cwd}`, onclick: () => activate(id), onauxclick: (e: MouseEvent) => e.button === 1 && void closeTab(id) },
      status ? dot(status) : h('span.tab-kind', { text: t.kind === 'shell' ? '>_' : '▤' }),
      key ? h('span.tab-key', { text: key }) : null,
      h('span.tab-title', { text: title }),
      h('button.tab-x', {
        title: 'Close tab (Ctrl+W)',
        text: '×',
        onclick: (e: MouseEvent) => {
          e.stopPropagation();
          void closeTab(id);
        },
      }),
    );
  });
  tabstrip.replaceChildren(boardTab, ...tabs);
}

function addTab(info: TabInfo, kind: 'claude' | 'shell' | 'docs'): void {
  if (state.tabs.has(info.tab)) return;
  state.tabs.set(info.tab, { info, kind, exited: false });
  state.order.push(info.tab);
  if (kind !== 'docs') createTerm(info.tab, termsHost);
  renderTabs();
}

function activate(view: string): void {
  if (view !== 'board' && !state.tabs.has(view)) return;
  state.view = view;
  const t = state.tabs.get(view);
  boardView.classList.toggle('hidden', view !== 'board');
  workView.classList.toggle('hidden', view === 'board');
  if (t) {
    const docsOnly = t.kind === 'docs';
    workView.classList.toggle('docs-only', docsOnly);
    if (!docsOnly) showTerm(view);
    const s = sessionOfTab(view);
    if (s) noteFocus(s.session.id);
    // WS-5: the work item's docs sit next to its session; an ad-hoc session has none.
    const item = itemOfTab(view);
    workView.classList.toggle('no-pane', !item);
    void pane.show(item);
    requestAnimationFrame(refitAll);
  } else {
    void pane.leaveDoc();
  }
  renderTabs();
}

async function closeTab(id: string): Promise<void> {
  const t = state.tabs.get(id);
  if (!t) return;
  // TERM-4: a tab whose process still runs asks first.
  if (t.kind !== 'docs' && !t.exited && (await api.isRunning(id))) {
    const ok = await confirmBox('Close tab?', `“${t.info.title}” is still running. Closing the tab ends it.`, 'Close tab');
    if (!ok) return;
  }
  if (t.kind !== 'docs') await api.closeTab(id);
  removeTab(id);
}

function removeTab(id: string): void {
  const i = state.order.indexOf(id);
  if (i === -1) return;
  state.order.splice(i, 1);
  state.tabs.delete(id);
  disposeTerm(id);
  if (state.view === id) activate(state.order[Math.min(i, state.order.length - 1)] ?? 'board');
  else renderTabs();
}

function openDocsTab(item: string): void {
  const existing = state.order.find((id) => state.tabs.get(id)?.kind === 'docs' && state.tabs.get(id)?.info.item === item);
  if (existing) return activate(existing);
  const card = cardOf(item);
  const tab = `docs:${item}`;
  addTab({ tab, kind: 'claude', title: `${card?.key ?? ''} docs`, cwd: card?.repo ?? '', item }, 'docs');
  activate(tab);
}

actions.activate = activate;
actions.openDetail = (item) => void detailDialog(item);
actions.openDocsTab = openDocsTab;
actions.opened = (info) => {
  if (info) {
    if (!state.tabs.has(info.tab)) addTab(info, info.kind);
    activate(info.tab);
  }
};
actions.refreshBoard = async () => {
  state.board = await api.board();
  renderBoard();
  renderTabs();
};

// ---------- splitter ----------

const savedWidth = Number(localStorage.getItem('paneWidth'));
if (savedWidth > 200) workView.style.setProperty('--pane-w', `${savedWidth}px`);
splitter.addEventListener('mousedown', (e) => {
  e.preventDefault();
  const move = (ev: MouseEvent) => {
    const r = workView.getBoundingClientRect();
    const w = Math.min(Math.max(r.right - ev.clientX, 280), r.width - 300);
    workView.style.setProperty('--pane-w', `${w}px`);
    localStorage.setItem('paneWidth', String(Math.round(w)));
    refitAll();
  };
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    refitAll();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
});
window.addEventListener('resize', () => refitAll());

// ---------- top bar ----------

$('new-claude').addEventListener('click', () => folderPicker('claude'));
$('new-shell').addEventListener('click', () => folderPicker('shell'));
$('new-item').addEventListener('click', () => intakeDialog());
$('open-archive').addEventListener('click', () => void archiveDialog());
$('open-settings').addEventListener('click', () => void settingsDialog());

window.addEventListener('keydown', (e) => {
  if (!e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  const inTerm = (document.activeElement as HTMLElement | null)?.closest('.term');
  if (k === 'b' && !inTerm) activate('board');
  else if (k === 't' && !e.shiftKey) folderPicker('claude');
  else if (k === 't' && e.shiftKey) folderPicker('shell');
  else if (k === 'n' && e.shiftKey) intakeDialog();
  else if (k === 'w' && state.view !== 'board') void closeTab(state.view);
  else if (k === 'tab') {
    const views = ['board', ...state.order];
    const i = views.indexOf(state.view);
    activate(views[(i + (e.shiftKey ? views.length - 1 : 1)) % views.length]);
  } else return;
  e.preventDefault();
});

// ---------- events from main ----------

api.on((e: MainEvent) => {
  switch (e.kind) {
    case 'board': {
      state.board = e.board;
      renderBoard();
      renderTabs();
      if (state.view !== 'board') {
        const s = sessionOfTab(state.view);
        if (s && state.focusOrder[0] !== s.session.id) noteFocus(s.session.id);
        const item = itemOfTab(state.view);
        workView.classList.toggle('no-pane', !item);
        void pane.show(item);
      }
      break;
    }
    case 'pty-data':
      writeTerm(e.tab, e.data);
      break;
    case 'pty-exit': {
      const t = state.tabs.get(e.tab);
      if (t) {
        t.exited = true;
        termExited(e.tab, e.code);
        renderTabs();
      }
      break;
    }
    case 'tab-opened':
      addTab(e.info, e.info.kind);
      if (e.focus) activate(e.info.tab);
      break;
    case 'focus-tab':
      activate(e.tab);
      break;
    case 'doc':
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
        {
          label: 'Review',
          primary: true,
          run: () => {
            pane.openDiffFor(e.item);
            actions.openDocsTab(e.item);
          },
        },
        { label: 'Later', run: () => {} },
      ], 20000);
      break;
    }
    case 'toast':
      toast(e.text);
      break;
    case 'limits':
      setLimits(e.view);
      break;
  }
});

void initUsage();

void (async () => {
  state.board = await api.board();
  for (const t of await api.tabs()) addTab(t, t.kind);
  renderBoard();
  renderTabs();
})();

// For the e2e tests: a read-only window into the UI state.
(window as unknown as { __cockpit: unknown }).__cockpit = { state, termText, termSize, termOptions, pane };
