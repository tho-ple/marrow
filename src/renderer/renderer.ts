import type { MainEvent, TabInfo } from '../shared/api';
import { doneLabel } from '../core/flow';
import { wipCount } from '../core/lanes';
import { actions } from './actions';
import { folderPicker, newSpecDialog, openDialog, settingsDialog } from './dialogs';
import { $, api, h } from './dom';
import { allSessions, entries, selectedItem, sessionsOf, type SessionEntry } from './entries';
import { closeSessionEntry, docsChanged, expand, markCurrent, renderExplorer } from './explorer';
import { palette } from './palette';
import { CHANGES, Pane } from './pane';
import { initReminders } from './reminders';
import { cardOf, itemOfTab, noteFocus, sessionOfTab, state } from './state';
import { createTerm, disposeTerm, refitAll, showTerm, termExited, termOptions, termSize, termText, writeTerm } from './terminals';
import { confirmBox, toast } from './ui';
import { initUsage, setLimits } from './usage';

/**
 * IDE-1: one window like Rider. Left the explorer (specs and sessions by what they need from
 * me), in the middle the selected spec: the glance, its artifacts as tabs and its sessions in a
 * tool window below. A session without a spec gets the whole middle as its terminal.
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
  createTerm(info.tab, termsHost);
}

function removeTab(id: string): void {
  const i = state.order.indexOf(id);
  if (i === -1) return;
  state.order.splice(i, 1);
  state.tabs.delete(id);
  disposeTerm(id);
  if (state.view === id) state.view = null;
  for (const [k, v] of state.lastTab) if (v === id) state.lastTab.delete(k);
  if (state.sel?.kind === 'loose' && state.sel.key === id) state.sel = null;
  render();
}

/** Shows one terminal (or none) in the tool window. */
function showView(tab: string | null): void {
  state.view = tab;
  showTerm(tab ?? '');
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
const savedH = Number(localStorage.getItem('marrow.toolH'));
if (savedH > 80) center.style.setProperty('--tool-h', `${savedH}px`);

function renderToolhead(): void {
  const it = selectedItem();
  if (!it) {
    toolhead.replaceChildren();
    return;
  }
  const list = sessionsOf(it.id);
  const grip = h('div.tool-grip', { title: 'Drag to resize' });
  grip.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const move = (ev: MouseEvent) => {
      const r = center.getBoundingClientRect();
      const hgt = Math.min(Math.max(r.bottom - ev.clientY - 30, 90), r.height - 160);
      center.style.setProperty('--tool-h', `${hgt}px`);
      localStorage.setItem('marrow.toolH', String(Math.round(hgt)));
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
  toolhead.replaceChildren(
    grip,
    h('span.tool-title', { text: `Sessions · ${it.key}` }),
    ...list.map((s) =>
      h(
        'div.stab',
        { class: s.tab && s.tab === state.view ? 'active' : '', 'data-session': s.key, title: `${s.name}\n${s.cwd}`, onclick: () => void showSession(s), onauxclick: (e: MouseEvent) => e.button === 1 && void closeSessionEntry(s) },
        h('span.dot', { class: `s-${s.status}` }),
        h('span.stab-name', { text: s.name }),
        s.tab ? h('button.stab-x', { text: '×', title: 'Close session', onclick: (e: MouseEvent) => (e.stopPropagation(), void closeSessionEntry(s)) }) : h('span.tag', { text: 'outside' }),
      ),
    ),
    h('button.stab-add', { text: '+', title: `New Claude session for ${it.key} (Ctrl+T)`, onclick: () => void newSession(it.id) }),
    h('span.spacer'),
    h('button.tool-toggle', { text: toolMin ? '▴ show' : '▾ hide', title: 'Show or hide the sessions (Ctrl+J)', onclick: () => (toolOpen(toolMin), render(), requestAnimationFrame(refitAll)) }),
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
        h('span.loose-ic', { text: s.kind === 'shell' ? '$' : '❯' }),
        h('strong.ov-headline', { text: word }),
        h('span.muted.small', { text: `${s.kind === 'shell' ? 'shell' : 'session'} without a spec · ${s.cwd}` }),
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
      h('h2', { text: 'Pick a spec or a session on the left.' }),
      h('p.muted', { text: 'Input holds what asks you something or waits for you. Working and parked stay on the quiet line below it.' }),
      h(
        'div.empty-actions',
        {},
        h('button.primary', { text: '+ New spec', onclick: () => newSpecDialog() }),
        h('button', { text: 'Open…', onclick: () => void openDialog() }),
        h('button', { text: '❯ Session', onclick: () => folderPicker('claude') }),
      ),
      h('p.muted.small', { text: 'Ctrl+K searches everything · Ctrl+Shift+N new spec · Ctrl+T new session · Ctrl+J sessions · Ctrl+Tab through Input' }),
    ),
  );
}

// ---------- the rest of the chrome ----------

const looseSel = () => (state.sel?.kind === 'loose' ? allSessions().find((s) => s.key === (state.sel as { key: string }).key) : undefined);

function renderCrumb(): void {
  const it = selectedItem();
  const loose = looseSel();
  $('crumb').replaceChildren(
    ...(it
      ? [h('span.key', { text: it.key }), h('span.crumb-title', { text: it.title }), h('span.crumb-path', { text: it.worktree ?? it.repo })]
      : loose
        ? [h('span.key.loose', { text: loose.kind === 'shell' ? '$' : '❯' }), h('span.crumb-title', { text: loose.name }), h('span.crumb-path', { text: loose.cwd })]
        : []),
  );
}

function renderStatus(): void {
  const all = entries();
  const asks = all.filter((e) => e.state === 'asks').length;
  const working = all.filter((e) => e.state === 'working').length;
  const wip = wipCount(all);
  const it = selectedItem();
  $('status').replaceChildren(h('div.status-body', {},
    h(
      'button.st-item',
      {
        title: 'Show the first one that asks',
        onclick: () => {
          const e = all.find((x) => x.state === 'asks');
          if (e) select(e.kind === 'item' ? { kind: 'item', id: e.id } : { kind: 'loose', key: e.id });
        },
      },
      h('span.dot.e-asks'),
      `${asks} asks`,
    ),
    h('span.st-item', {}, h('span.dot.e-working'), `${working} working`),
    h('span.st-item', { class: wip > state.wipLimit ? 'over' : '', title: 'Work in progress against your limit (settings)', text: `WIP ${wip}/${state.wipLimit}` }),
    h('span.spacer'),
    it ? h('span.st-item', { text: `${it.branch || ''}${it.worktree ? ' · own worktree' : ''}` }) : null,
    it ? h('span.st-item.path', { text: it.folder }) : null,
  ));
}

function render(): void {
  if (state.sel?.kind === 'item' && !selectedItem()) state.sel = null;
  if (state.sel?.kind === 'loose' && !looseSel()) state.sel = null;
  const it = selectedItem();
  const loose = looseSel();
  center.className = `center ${it ? 'mode-item' : loose ? 'mode-loose' : 'mode-empty'}${toolMin ? ' tool-min' : ''}${it && state.view === null ? ' no-term' : ''}`;
  if (loose) renderLoose(loose);
  if (!it && !loose) {
    glance.replaceChildren();
    renderWelcome();
  }
  if (it && state.view === null) {
    const ss = sessionsOf(it.id);
    termsHost.dataset.empty = !ss.length
      ? `No session for ${it.key}. + starts one; nothing starts on its own.`
      : ss.every((s) => !s.tab)
        ? `${ss.length === 1 ? `“${ss[0].name}” runs` : `${ss.length} sessions run`} outside Marrow, in another window. Click it above to resume it here.`
        : 'Pick a session above.';
  }
  renderToolhead();
  renderExplorer();
  renderCrumb();
  renderStatus();
}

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
  const inTerm = (document.activeElement as HTMLElement | null)?.closest('.term');
  if (k === 'k' && !inTerm) palette(pane);
  else if (k === 't' && !e.shiftKey) {
    const it = selectedItem();
    if (it) void newSession(it.id);
    else folderPicker('claude');
  } else if (k === 't' && e.shiftKey) folderPicker('shell');
  else if (k === 'n' && e.shiftKey) newSpecDialog();
  else if (k === 'j') {
    toolOpen(toolMin);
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
      if (state.sel?.kind === 'item') void pane.syncPhase();
      render();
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
    case 'limits':
      setLimits(e.view);
      break;
  }
});

initReminders(() => renderExplorer());
void initUsage();

void (async () => {
  state.wipLimit = (await api.settings()).wipLimit ?? 3;
  state.board = await api.board();
  for (const t of await api.tabs()) addTab(t);
  // Start where it needs me: the first spec that asks; else nothing selected.
  const first = entries().find((x) => x.state === 'asks' && x.kind === 'item');
  if (first) select({ kind: 'item', id: first.id });
  else render();
})();

// For the e2e tests: a read-only window into the UI state.
(window as unknown as { __cockpit: unknown }).__cockpit = { state, termText, termSize, termOptions, pane };
