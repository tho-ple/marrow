import { inputOrder, wipCount } from '../core/lanes';
import type { ItemView, ParkedView } from '../core/store';
import type { PaneDoc } from '../shared/api';
import { actions } from './actions';
import { $, api, h, relTime } from './dom';
import { entries, sessionsOf, whyWord, type Entry, type SessionEntry } from './entries';
import { archiveCard, ownWorktree, phaseDone, resumeParked } from './itemActions';
import { CHANGES } from './pane';
import { age, icon, type IconName } from './icons';
import { bell, evaluate } from './reminders';
import { state } from './state';
import type { LastSession } from '../core/lastOpen';
import { confirmBox, toast } from './ui';
import { cancelCard, detailDialog } from './dialogs';

/**
 * IDE-1: the explorer is the board. One lane, Input: specs and sessions that ask me something
 * or wait for me. Working and parked fold into one quiet line. A spec unfolds into its
 * artifacts and its sessions; a session without a spec is a row of its own, styled as a shell.
 */

const OVERVIEW = '#overview';
const SESSION_TYPE = 'application/x-marrow-session';
const docs = new Map<string, PaneDoc[]>();
const loading = new Set<string>();
const expanded = new Set<string>(JSON.parse(localStorage.getItem('marrow.expanded') ?? '[]') as string[]);
let quietOpen = localStorage.getItem('marrow.quiet') === '1';
const saveExpanded = () => localStorage.setItem('marrow.expanded', JSON.stringify([...expanded]));

/** What the pane has open now, so the tree can mark it. */
let current: { item: string | null; key: string | null } = { item: null, key: null };
export function markCurrent(item: string | null, key: string | null, list?: PaneDoc[]): void {
  current = { item, key };
  if (item && list) docs.set(item, list);
  renderExplorer();
}

/** The docs of an item changed on disk: list them again if it is unfolded. */
export function docsChanged(item: string): void {
  docs.delete(item);
  if (expanded.has(item)) renderExplorer();
}

export function expand(item: string): void {
  if (expanded.has(item)) return;
  expanded.add(item);
  saveExpanded();
}

async function loadDocs(item: string): Promise<void> {
  if (loading.has(item)) return;
  loading.add(item);
  try {
    docs.set(item, await api.paneDocs(item));
  } finally {
    loading.delete(item);
  }
  renderExplorer();
}

/** LAST-1: what was open when Marrow closed. Only an offer: nothing starts by itself. */
let last: LastSession[] = [];
export function setLast(list: LastSession[]): void {
  last = list;
  renderExplorer();
}
async function resumeLast(list: LastSession[]): Promise<void> {
  const gone: string[] = [];
  for (const [i, s] of list.entries()) {
    const info = await api.resume(s.id, i === 0);
    if (info) continue;
    gone.push(s.id);
  }
  if (gone.length) {
    await api.forgetLast(gone);
    toast(gone.length === 1 ? 'That session can’t be resumed any more.' : `${gone.length} sessions can’t be resumed any more.`);
  }
}
function lastBox(): HTMLElement {
  const key = (s: LastSession) => state.board.items.find((i) => i.id === s.item)?.key;
  return h(
    'section.last-open',
    { 'aria-label': 'Open last time' },
    h('div.last-head', {}, h('strong', { text: 'Open last time' }), h('span.spacer'), h('button.link.small', { text: 'Resume all', onclick: () => void resumeLast(last) }), h('button.icon-btn', { title: 'Dismiss; they stay under Open…', 'aria-label': 'Dismiss', onclick: () => void api.forgetLast(last.map((s) => s.id)) }, icon('x', 12))),
    ...last.map((s) => h('button.last-row', { title: `${s.name}\n${s.cwd}`, 'data-session': s.id, onclick: () => void resumeLast([s]) }, key(s) ? h('span.key', { text: key(s)! }) : null, h('span.last-name', { text: s.name }), h('span.muted', { text: 'resume' }))),
  );
}

export function renderExplorer(): void {
  const all = entries();
  const input = inputOrder(all);
  const working = all.filter((e) => e.state === 'working');
  const parked = state.board.parked;
  const wip = wipCount(all);
  const over = wip > state.wipLimit;

  const tree = $('tree');
  const top = tree.scrollTop;
  tree.replaceChildren(h('div.tree-body', {},
    last.length ? lastBox() : null,
    h('div.lanehead.l-input', { title: 'Asks you something, or stopped and waits for you' }, h('span.lane-bar'), h('span.lane-name', { text: 'Input' }), h('span.lane-count', { text: String(input.length) })),
    ...input.map(row),
    input.length === 0 ? h('div.lane-empty', { text: working.length ? 'Nothing waits for you. The rest is working.' : 'Nothing here yet. + New starts a spec from a prompt.' }) : null,
    h(
      'button.quiet',
      { class: `${quietOpen ? 'open' : ''} ${over ? 'over' : ''}`, title: 'Working and parked stay out of the way until you open them', onclick: () => ((quietOpen = !quietOpen), localStorage.setItem('marrow.quiet', quietOpen ? '1' : '0'), renderExplorer()) },
      h('span.tw', { class: quietOpen ? 'down' : '' }, icon('chevron', 12)),
      h('span.dot.s-working'),
      h('span', { text: `${working.length} working` }),
      h('span.dot.s-parked'),
      h('span', { text: `${parked.length} parked` }),
      h('span.wip', { title: `Specs and sessions asking or working, against your limit (${state.wipLimit}, in settings)`, text: `WIP ${wip}/${state.wipLimit}` }),
    ),
    quietOpen
      ? h(
          'div.quiet-body',
          {},
          h('div.lanehead.l-working', {}, h('span.lane-bar'), h('span.lane-name', { text: 'Working' }), h('span.lane-count', { text: String(working.length) })),
          working.map(row),
          working.length === 0 ? h('div.lane-empty', { text: 'Nothing is working.' }) : null,
          h('div.lanehead.l-parked', { title: 'Archived or cancelled before they were done' }, h('span.lane-bar'), h('span.lane-name', { text: 'Parked' }), h('span.lane-count', { text: String(parked.length) })),
          parked.map(parkedRow),
          parked.length === 0 ? h('div.lane-empty', { text: 'Nothing parked.' }) : null,
        )
      : null,
  ));
  tree.scrollTop = top;

  evaluate(
    all.map((e) => ({
      id: `${e.kind}:${e.id}`,
      label: e.kind === 'item' ? e.item!.key : e.session!.name,
      state: e.state,
      open: () => (e.kind === 'item' ? actions.select({ kind: 'item', id: e.id }) : actions.select({ kind: 'loose', key: e.id })),
    })),
  );
}

function row(e: Entry): HTMLElement {
  return e.kind === 'item' ? itemNode(e) : looseNode(e.session!, e);
}

const selected = (e: Entry) => (e.kind === 'item' ? state.sel?.kind === 'item' && state.sel.id === e.id : state.sel?.kind === 'loose' && state.sel.key === e.id);

function itemNode(e: Entry): HTMLElement {
  const item = e.item!;
  const open = expanded.has(item.id);
  const why = whyWord(e.state, item);
  const head = h(
    'div.node.spec',
    {
      class: selected(e) ? 'sel' : '',
      'data-item': item.id,
      'data-key': item.key,
      tabindex: 0,
      role: 'treeitem',
      'aria-expanded': open ? 'true' : 'false',
      title: `${item.key} · ${item.title}\n${item.repo}${item.worktree ? `\nown worktree: ${item.worktree}` : ''}`,
      onclick: () => {
        expand(item.id);
        actions.select({ kind: 'item', id: item.id });
      },
      onkeydown: (ev: KeyboardEvent) => ev.key === 'Enter' && actions.select({ kind: 'item', id: item.id }),
      ondragover: (ev: DragEvent) => {
        if (!ev.dataTransfer?.types.includes(SESSION_TYPE)) return;
        ev.preventDefault();
        (ev.currentTarget as HTMLElement).classList.add('drop-attach');
      },
      ondragleave: (ev: DragEvent) => (ev.currentTarget as HTMLElement).classList.remove('drop-attach'),
      ondrop: (ev: DragEvent) => {
        (ev.currentTarget as HTMLElement).classList.remove('drop-attach');
        const session = ev.dataTransfer?.getData(SESSION_TYPE);
        if (!session) return;
        ev.preventDefault();
        void api.attach(session, item.id).then(() => toast(`The session belongs to ${item.key} now.`));
      },
    },
    h('button.tw', {
      class: open ? 'down' : '',
      title: open ? 'Fold' : 'Unfold',
      onclick: (ev: MouseEvent) => {
        ev.stopPropagation();
        if (open) expanded.delete(item.id);
        else expanded.add(item.id);
        saveExpanded();
        renderExplorer();
      },
    }, icon('chevron', 12)),
    h('span.dot', { class: `e-${e.state}` }),
    h('span.key', { text: item.key }),
    h('span.lbl', { text: item.title }),
    why ? h('span.why', { class: `w-${why.replace(' ', '-')}`, text: why }) : null,
    why ? null : h('span.age', { text: age(item.updatedAt), title: `Last change ${relTime(item.updatedAt)}` }),
    bell({ id: `item:${item.id}`, label: item.key, state: e.state }),
    h('button.more', { 'aria-label': 'More', title: 'More: details, own worktree, done, archive', onclick: (ev: MouseEvent) => (ev.stopPropagation(), itemMenu(ev.currentTarget as HTMLElement, item)) }, icon('more', 14)),
  );
  if (!open) return h('div.branch', {}, head);
  const list = docs.get(item.id);
  if (!list) void loadDocs(item.id);
  const cur = (key: string) => current.item === item.id && current.key === key;
  const art = (key: string, ic: IconName, name: string, changed = false, title = name) =>
    h(
      'div.node.leaf',
      { class: cur(key) ? 'sel' : '', 'data-art': key, tabindex: 0, title, onclick: () => actions.openArtifact(item.id, key), onkeydown: (ev: KeyboardEvent) => ev.key === 'Enter' && actions.openArtifact(item.id, key) },
      h('span.ic', {}, icon(ic, 14)),
      h('span.lbl', { text: name }),
      changed ? h('span.nmeta.new', { text: 'new', title: 'changed since you last read it' }) : null,
    );
  const sessions = sessionsOf(item.id);
  return h(
    'div.branch.open',
    {},
    head,
    h(
      'div.kids',
      {},
      h('div.sub', {}, h('div.node.group', { text: 'Artifacts' })),
      h(
        'div.kids',
        {},
        art(OVERVIEW, 'overview', 'overview', false, 'Where it stands: what it is, checks, hand-off, workflow, log'),
        ...(list ?? []).map((d) => art(d.rel, d.rel.startsWith('specs/') || /spec\.md$/i.test(d.rel) ? 'spec' : 'file', d.rel.startsWith('specs/') ? d.rel.split('/').slice(2).join('/').replace(/\.md$/i, '') : d.name, d.changed, d.rel)),
        list === undefined ? h('div.node.leaf.muted', { text: '…' }) : null,
        art(CHANGES, 'changes', 'changes', false, 'What the agent changed in the code, with what the docs say about each file'),
      ),
      h('div.sub', {}, h('div.node.group', { text: 'Sessions' })),
      h(
        'div.kids',
        {},
        ...sessions.map((s) => sessionLeaf(item, s)),
        h('div.node.leaf.add', { tabindex: 0, title: `New Claude session in ${item.folder}, part of ${item.key}`, onclick: () => actions.newSession(item.id) }, h('span.ic', {}, icon('plus', 14)), h('span.lbl', { text: 'New session' })),
      ),
    ),
  );
}

const statusWord = (s: SessionEntry) =>
  s.status === 'needs-input' ? 'asks' : s.status === 'working' || s.status === 'starting' ? 'working' : s.status === 'ended' ? 'ended' : s.status === 'shell' ? 'shell' : s.tab ? 'idle' : 'outside';

function sessionLeaf(item: ItemView, s: SessionEntry): HTMLElement {
  const on = state.sel?.kind === 'item' && state.sel.id === item.id && state.view !== null && state.view === s.tab;
  return h(
    'div.node.leaf.session',
    { class: on ? 'sel' : '', 'data-session': s.key, tabindex: 0, title: `${s.name}\n${s.cwd}`, onclick: () => actions.showSession(s), onkeydown: (ev: KeyboardEvent) => ev.key === 'Enter' && actions.showSession(s) },
    h('span.dot', { class: `s-${s.status}` }),
    h('span.lbl', { text: s.name }),
    h('span.nmeta', { text: statusWord(s) }),
    closeBtn(s),
  );
}

/** The ✕ on a session row, beside the bell; only for sessions Marrow has open. */
function closeBtn(s: SessionEntry): HTMLElement | null {
  if (!s.tab) return null;
  return h('button.row-x', { title: 'Close session', 'aria-label': `Close ${s.name}`, onclick: (ev: MouseEvent) => (ev.stopPropagation(), void closeSessionEntry(s)) }, icon('x', 12));
}

function looseNode(s: SessionEntry, e: Entry): HTMLElement {
  const why = e.state === 'asks' ? 'asks' : e.state === 'ready' && s.kind === 'claude' ? (s.status === 'ended' ? 'ended' : s.tab ? 'idle' : 'outside') : '';
  return h(
    'div.branch',
    {},
    h(
      'div.node.loose',
      {
        class: `${selected(e) ? 'sel' : ''} k-${s.kind}`,
        'data-loose': s.key,
        tabindex: 0,
        role: 'treeitem',
        title: `${s.name}\n${s.cwd}${s.session ? '\nDrag onto a spec to make it part of it' : ''}`,
        draggable: s.session ? 'true' : null,
        ondragstart: (ev: DragEvent) => s.session && ev.dataTransfer?.setData(SESSION_TYPE, s.session.id),
        onclick: () => actions.select({ kind: 'loose', key: s.key }), onkeydown: (ev: KeyboardEvent) => ev.key === 'Enter' && actions.select({ kind: 'loose', key: s.key }) },
      h('span.tw'),
      h('span.dot', { class: `s-${s.status}` }),
      h('span.ic', {}, icon(s.kind === 'shell' ? 'terminal' : 'chat', 14)),
      h('span.lbl', { text: s.name }),
      h('span.tag.kind', { text: s.kind === 'shell' ? 'shell' : 'session' }),
      why ? h('span.why', { class: `w-${why}`, text: why }) : null,
      s.kind === 'claude' ? bell({ id: `loose:${s.key}`, label: s.name, state: e.state }) : null,
      closeBtn(s),
    ),
  );
}

function parkedRow(p: ParkedView): HTMLElement {
  return h(
    'div.branch',
    {},
    h(
      'div.node.parked',
      { 'data-parked': p.id, 'data-key': p.key, title: `${p.key} · ${p.title}\nstopped in ${p.phase} · archived ${relTime(p.archivedAt)}\n${p.repo}` },
      h('span.tw'),
      h('span.dot.s-parked'),
      h('span.key', { text: p.key }),
      h('span.lbl', { text: p.title }),
      h('span.nmeta', { text: p.phase }),
      h('button.mini.primary.resume', {
        text: 'Resume',
        title: 'Back in the explorer, with a session that picks up where it stopped',
        onclick: async (ev: MouseEvent) => {
          ev.stopPropagation();
          const t = await resumeParked(p);
          expand(p.id);
          await actions.refreshBoard();
          actions.select({ kind: 'item', id: p.id });
          actions.opened(t);
          toast(`${p.key} resumed.`);
        },
      }),
      h('button.mini', { text: '✓', title: 'It is finished after all: mark it done', onclick: (ev: MouseEvent) => (ev.stopPropagation(), void api.parkedDone(p.id).then((ok) => ok && toast(`${p.key}: done.`))) }),
    ),
  );
}

function itemMenu(anchor: HTMLElement, item: ItemView): void {
  document.querySelector('.menu-pop')?.remove();
  const entry = (text: string, run: () => unknown, cls = '') => h('button', { class: cls, text, onclick: () => (box.remove(), void run()) });
  const box = h(
    'div.menu-pop',
    { role: 'menu' },
    entry('Details and log…', () => detailDialog(item.id)),
    item.phase !== 'done' ? entry(item.phase === 'spec' ? '✓ Approve spec' : '✓ Done', () => phaseDone(item)) : null,
    item.worktree ? null : entry('Own worktree', () => ownWorktree(item)),
    item.canArchive ? entry('Archive', () => archiveCard(item)) : entry('Park (cancel for now)', () => cancelCard(item)),
    entry('Show folder', () => api.showFile(item.id, `.work/${item.key}/task.md`)),
  );
  document.body.append(box);
  const r = anchor.getBoundingClientRect();
  box.style.left = `${Math.min(r.left, window.innerWidth - 220)}px`;
  box.style.top = `${r.bottom + 4}px`;
  const away = (e: MouseEvent) => {
    if (!box.contains(e.target as Node)) {
      box.remove();
      document.removeEventListener('mousedown', away, true);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', away, true));
}

export async function closeSessionEntry(s: SessionEntry): Promise<boolean> {
  if (!s.tab) return false;
  const t = state.tabs.get(s.tab);
  if (t && !t.exited && (await api.isRunning(s.tab))) {
    const ok = await confirmBox('Close session?', `“${s.name}” is still running. Closing it ends it.`, 'Close');
    if (!ok) return false;
  }
  await api.closeTab(s.tab);
  actions.closed(s.tab);
  return true;
}
