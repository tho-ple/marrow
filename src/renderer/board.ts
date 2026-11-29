import { LANE_TITLE, LANES, type Lane } from '../core/board';
import { doneLabel } from '../core/flow';
import type { ItemView, ParkedView, SessionCard, SessionView } from '../core/store';
import { actions } from './actions';
import { cancelCard, folderPicker, intakeDialog } from './dialogs';
import { $, api, dot, h, relTime } from './dom';
import { state } from './state';
import { confirmBox, promptBox, toast } from './ui';

const DRAG_TYPE = 'application/x-cockpit-card';
const SESSION_TYPE = 'application/x-cockpit-session';

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/**
 * The board is about sessions: each live session is a card, in the lane its own status puts
 * it (ATT-1). Work items sit in the sidebar: what a session works on, not what gets sorted.
 */
export function renderBoard(): void {
  const root = $('board-view');
  const b = state.board;
  const empty =
    b.cards.length === 0
      ? h(
          'div.board-empty',
          {},
          h('p', { text: 'No session running.' }),
          h('p.muted', { text: 'Every Claude session shows up here by itself, in Marrow or outside it. A new session joins the work item of its folder when there is just one, or the item you start it from.' }),
          h('div.empty-actions', {}, h('button.primary', { text: 'New session', onclick: () => folderPicker('claude') })),
        )
      : null;
  const lanes = LANES.map((lane) => renderLane(lane, b.cards.filter((c) => c.lane === lane)));
  root.replaceChildren(
    ...([h('div.board-layout', {}, h('div.board-main', {}, empty, h('div.lanes', {}, lanes)), renderSidebar(b.items, b.parked))].filter(Boolean) as HTMLElement[]),
  );
}

// ---------- lanes: one card per session ----------

function renderLane(lane: Lane, cards: SessionCard[]): HTMLElement {
  const el = h(
    'section.lane',
    { 'data-lane': lane },
    h('header', {}, h('span.lane-title', { text: LANE_TITLE[lane] }), h('span.count', { text: String(cards.length) })),
    h('div.cards', {}, cards.map(renderCard)),
  );
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    el.classList.add('drop');
  });
  el.addEventListener('dragleave', (e) => {
    if (!el.contains(e.relatedTarget as Node)) el.classList.remove('drop');
  });
  el.addEventListener('drop', (e) => {
    el.classList.remove('drop');
    const id = e.dataTransfer?.getData(DRAG_TYPE);
    if (!id) return;
    e.preventDefault();
    void api.moveCard(id, lane);
  });
  return el;
}

function renderCard(card: SessionCard): HTMLElement {
  const s = card.session;
  const name = h('span.title', { text: s.name, title: `${s.name}\n${s.cwd}${s.message ? `\n${s.message}` : ''}\nDouble-click to rename` });
  name.addEventListener('dblclick', async (e) => {
    e.stopPropagation();
    const n = await promptBox('Rename session', 'Name', s.name);
    if (n !== null) await api.rename(s.id, n);
  });
  const chip = card.item
    ? h('button.item-chip', {
        title: 'Open the work item’s docs',
        onclick: (e: MouseEvent) => {
          e.stopPropagation();
          actions.openDocsTab(card.item!);
        },
      }, h('span.key', { text: card.key ?? '' }), card.phase ? h('span.chip-phase', { text: card.phase }) : null)
    : h('span.no-item', { text: 'no work item', title: 'Drag onto a work item on the right to attach it' });
  const el = h(
    'article.card',
    { draggable: 'true', 'data-id': card.id, 'data-session': s.id, 'data-key': card.key ?? '', tabindex: 0 },
    h('div.card-head', {}, dot(s.status), name, s.external ? h('span.tag', { text: 'external', title: 'Started outside Marrow' }) : null),
    h('div.card-meta', {}, chip, h('span.repo', { text: base(s.cwd), title: s.cwd })),
    s.status === 'needs-input' && s.message ? h('div.card-msg', { text: s.message }) : null,
  );
  el.addEventListener('click', () => void openSession(s));
  el.addEventListener('keydown', (e) => e.key === 'Enter' && void openSession(s));
  el.addEventListener('dragstart', (e) => {
    e.dataTransfer?.setData(DRAG_TYPE, card.id);
    e.dataTransfer?.setData(SESSION_TYPE, s.id);
    el.classList.add('dragging');
  });
  el.addEventListener('dragend', () => el.classList.remove('dragging'));
  return el;
}

async function openSession(s: SessionView): Promise<void> {
  if (s.tab) {
    actions.activate(s.tab);
    return;
  }
  // SES-3: a session started outside Cockpit can be resumed here.
  const ok = await confirmBox('Session outside Marrow', `“${s.name}” runs outside Marrow. Resume it in a Marrow tab?`, 'Resume in Marrow');
  if (ok) actions.opened(await api.resume(s.id));
}

// ---------- sidebar: every work item the same way, as many in parallel as I like ----------

const norm = (p: string) => p.toLowerCase().replace(/[\\/]+$/, '');

/** The item a new session in `folder` joins: its own worktree, or the repo's one open item (as main decides). */
export function itemInFolder(items: ItemView[], folder: string): ItemView | undefined {
  const open = items.filter((i) => i.phase !== 'done');
  const own = open.filter((i) => i.worktree && norm(i.worktree) === norm(folder));
  if (own.length === 1) return own[0];
  const here = open.filter((i) => !i.worktree && norm(i.repo) === norm(folder));
  return here.length === 1 ? here[0] : undefined;
}

function renderSidebar(items: ItemView[], parked: ParkedView[]): HTMLElement {
  const groups = new Map<string, { repo: string; items: ItemView[]; parked: ParkedView[] }>();
  const group = (repo: string) => groups.get(norm(repo)) ?? groups.set(norm(repo), { repo, items: [], parked: [] }).get(norm(repo))!;
  for (const i of items) group(i.repo).items.push(i);
  for (const p of parked) group(p.repo).parked.push(p);
  const body = [...groups.values()].map((g) => {
    const open = g.items.filter((i) => i.phase !== 'done');
    const done = g.items.filter((i) => i.phase === 'done');
    return h(
      'section.item-group',
      {},
      h('h4', { title: g.repo }, h('span', { text: base(g.repo) }), h('span.muted', { text: ` · ${open.length} open` }), g.parked.length ? h('span.parked-count', { text: ` · ${g.parked.length} parked` }) : null),
      open.map((i) => renderItem(i, items)),
      // Done ones stay in sight, dimmed, until I archive them.
      done.map((i) => renderItem(i, items)),
      renderParked(g.repo, g.parked),
    );
  });
  return h(
    'aside.items-side',
    {},
    h(
      'header',
      {},
      h('span.lane-title', { text: 'Work items' }),
      h('span.spacer'),
      h('button.mini', { text: '+ new', title: 'New work item (Ctrl+Shift+N)', onclick: () => intakeDialog() }),
    ),
    items.length === 0 && parked.length === 0
      ? h('p.muted.small', { text: 'No work items. Every .work/<KEY>/ folder in your projects shows up here by itself, whoever made it. Sessions don’t need one.' })
      : null,
    body,
  );
}

/** Repos whose parked list I unfolded: kept across re-renders of the board. */
const parkedOpen = new Set<string>();

/**
 * Archived items with work left stay in sight: one line naming them, unfolded a row each with
 * where it stopped, to bring it back or call it done.
 */
function renderParked(repo: string, parked: ParkedView[]): HTMLElement | null {
  if (parked.length === 0) return null;
  const keys = parked.map((p) => p.key).join(', ');
  const open = parkedOpen.has(norm(repo));
  const el = h(
    'details.parked',
    { open: open ? '' : null },
    h('summary', { title: 'Archived, but not done. Unfold to restore one or mark it done.' }, h('span.parked-label', { text: `⏸ ${parked.length} parked with work left` }), h('span.parked-keys', { text: keys })),
    // Rows only when unfolded: a long archive costs one line on every board render.
    (open ? parked : []).map((p) =>
      h(
        'div.parked-row',
        { 'data-key': p.key },
        h('div.parked-head', {}, h('span.key', { text: p.key }), h('span.title', { text: p.title, title: p.title })),
        h(
          'div.parked-meta',
          {},
          h('span', { text: `stopped in ${p.phase} · archived ${relTime(p.archivedAt)}`, title: `stopped in ${p.phase} · archived ${relTime(p.archivedAt)}` }),
          h('button.mini.primary', { text: 'restore', title: 'Back on the board, where it stopped', onclick: stop(() => api.restore(p.id).then(() => toast(`${p.key} is back on the board.`))) }),
          h('button.mini', { text: '✓ done', title: 'It is finished after all: marks it done and it stays in the archive', onclick: stop(() => api.parkedDone(p.id).then((ok) => ok && toast(`${p.key}: done.`))) }),
        ),
      ),
    ),
  );
  el.addEventListener('toggle', () => {
    const now = (el as HTMLDetailsElement).open;
    if (now === open) return;
    if (now) parkedOpen.add(norm(repo));
    else parkedOpen.delete(norm(repo));
    renderBoard();
  });
  return el;
}

const stop = (fn: () => unknown) => (e: MouseEvent) => {
  e.stopPropagation();
  void fn();
};

function renderItem(item: ItemView, all: ItemView[]): HTMLElement {
  const el = h(
    'article.item',
    { class: item.phase === 'done' ? 'done' : '', 'data-id': item.id, 'data-key': item.key, tabindex: 0 },
    h(
      'div.card-head',
      {},
      h('span.key', { text: item.key }),
      h('span.title', { text: item.title, title: item.title }),
      h('button.icon', { text: '▤', title: 'Docs', onclick: stop(() => actions.openDocsTab(item.id)) }),
      h('button.icon.cancel', { text: '✕', title: 'Cancel work item (restorable from the archive)', onclick: stop(() => cancelCard(item)) }),
      h('button.icon', { text: '⋯', title: 'Details: sessions, move to a step, log', onclick: stop(() => actions.openDetail(item.id)) }),
    ),
    h(
      'div.card-meta',
      {},
      h('span.phase', { text: item.phase }),
      progress(item),
      item.worktree ? h('span.tag.wt', { text: `⑂ ${base(item.worktree)}`, title: `Own worktree: ${item.worktree}\nBranch: ${item.branch}` }) : null,
      item.sessions.length ? h('span.item-sessions', { title: item.sessions.map((s) => `${s.name} · ${s.status}`).join('\n') }, item.sessions.map((s) => dot(s.status))) : null,
    ),
    sideBySide(item, all),
    nextLine(item),
  );
  // COCKPIT-7: opening a work item shows where it stands; nothing starts until I press start.
  el.addEventListener('click', () => actions.openDocsTab(item.id));
  // SES-5: drop a session card onto a work item to attach it.
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes(SESSION_TYPE)) return;
    e.preventDefault();
    el.classList.add('drop-attach');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-attach'));
  el.addEventListener('drop', (e) => {
    const session = e.dataTransfer?.getData(SESSION_TYPE);
    el.classList.remove('drop-attach');
    if (!session) return;
    e.preventDefault();
    void api.attach(session, item.id);
  });
  return el;
}

/**
 * Items run in parallel freely. Only when two of them have sessions in the same folder at once
 * does it say so: their uncommitted changes mix there, and one click gives this one its own
 * worktree and branch.
 */
function sideBySide(item: ItemView, all: ItemView[]): HTMLElement | null {
  if (item.sessions.length === 0 || item.sharesWith.length === 0) return null;
  const busy = all.filter((o) => item.sharesWith.includes(o.key) && o.sessions.length > 0).map((o) => o.key);
  if (busy.length === 0) return null;
  return h(
    'div.side-by-side',
    { title: `${item.key} and ${busy.join(', ')} change files in the same folder: their uncommitted changes land in one commit.` },
    h('span', { text: `same folder as ${busy.join(', ')}` }),
    h('button.mini', { text: 'own worktree', onclick: stop(() => ownWorktree(item)) }),
  );
}

export async function ownWorktree(item: Pick<ItemView, 'id' | 'key'>): Promise<void> {
  const r = await api.ownWorktree(item.id);
  if (r.ok) toast(`${item.key} now works in ${r.folder}. New sessions start there; running ones stay where they are.`);
  else toast(`No worktree for ${item.key}: ${r.error}`);
}

function nextLine(item: ItemView): HTMLElement | null {
  const n = item.next;
  if (!n) return null;
  const buttons: HTMLElement[] = [];
  // TICK-1: without ticket text the card asks for one; /spec isn't offered.
  if (n.kind === 'ticket') buttons.push(h('button.mini.primary', { text: 'add ticket', title: `Write .work/${item.key}/ticket.md in your editor; then /spec can start`, onclick: stop(() => api.addTicket(item.id)) }));
  else if (n.kind !== 'done') buttons.push(h('button.mini.primary', { text: n.kind === 'skill' ? 'start /spec' : 'start session', title: `New Claude tab in ${item.folder}: ${n.command}`, onclick: stop(async () => actions.opened(await api.startStep(item.id))) }));
  if (n.kind !== 'done') buttons.push(h('button.mini', { text: `✓ ${doneLabel(item.phase)}`, title: n.kind === 'skill' ? 'The spec is agreed: the agent may build it. Nothing starts on its own (one click; you can add a note after)' : 'The work is finished (one click; you can add a note after)', onclick: stop(() => phaseDone(item)) }));
  if (n.kind === 'done') buttons.push(h('button.mini.primary', { text: 'archive', onclick: stop(() => archiveCard(item)) }));
  if (item.hasHandoff && n.kind !== 'done') buttons.push(h('button.mini', { text: 'continue', title: `Fresh session with /continue ${item.key}`, onclick: stop(async () => actions.opened(await api.continueItem(item.id))) }));
  return h('div.next', {}, h('span.next-label', { text: n.label, title: 'command' in n ? n.command : n.label }), h('span.next-actions', {}, buttons));
}

export async function phaseDone(card: Pick<ItemView, 'id' | 'key' | 'phase' | 'phases'>): Promise<void> {
  const from = card.phase;
  if (!(await api.phaseDone(card.id))) return;
  // The board push may not have arrived yet: the next step comes from the fixed flow.
  const input = h('input.note', { type: 'text', placeholder: 'Note (optional)' });
  const box = h('div', {}, h('div', { text: from === 'spec' ? `${card.key}: spec approved → work. Start a session when you want.` : `${card.key}: done.` }), input);
  const remove = toast(box, [{ label: 'Save note', run: () => api.logNote(card.id, input.value) }], 15000);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      void api.logNote(card.id, input.value);
      remove();
    }
  });
}

async function archiveCard(item: ItemView): Promise<void> {
  if (await api.archive(item.id)) toast(`${item.key} archived. Open the archive to restore it.`);
}

/** One segment per step (spec, work): done, now, to come. */
function progress(item: ItemView): HTMLElement | null {
  if (item.phases.length === 0) return null;
  const cur = item.phase === 'done' ? item.phases.length : item.phases.indexOf(item.phase);
  const n = Math.min(Math.max(cur, 0), item.phases.length);
  return h(
    'span.progress',
    { title: [...item.phases.map((p, i) => `${i < cur ? '✓' : i === cur ? '●' : '○'} ${p}`), ...(item.phase === 'done' ? ['✓ all done'] : [])].join('\n') },
    item.phases.map((_, i) => h('i', { class: i < cur ? 'done' : i === cur ? 'now' : '' })),
    h('span.progress-n', { text: `${n}/${item.phases.length}` }),
  );
}
