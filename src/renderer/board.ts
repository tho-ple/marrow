import { LANE_TITLE, LANES, type Lane } from '../core/board';
import type { ItemView, SessionCard, SessionView } from '../core/store';
import { actions } from './actions';
import { cancelCard, existingDialog, folderPicker, intakeDialog } from './dialogs';
import { $, api, dot, h } from './dom';
import { cardOf, state } from './state';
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
  const banner = b.workflowError
    ? h('div.banner', {}, h('strong', { text: 'Workflow file: ' }), b.workflowError, ' · The last good version stays active. ', h('button.link', { onclick: () => api.openWorkflow(), text: 'Open workflow.yaml' }))
    : null;
  const empty =
    b.cards.length === 0
      ? h(
          'div.board-empty',
          {},
          h('p', { text: 'No session running.' }),
          h('p.muted', { text: 'Every Claude session shows up here by itself, in Cockpit or outside it. A new session in a folder joins that folder’s active work item.' }),
          h('div.empty-actions', {}, h('button.primary', { text: 'New session', onclick: () => folderPicker('claude') })),
        )
      : null;
  const lanes = LANES.map((lane) => renderLane(lane, b.cards.filter((c) => c.lane === lane)));
  root.replaceChildren(
    ...([banner, h('div.board-layout', {}, h('div.board-main', {}, empty, h('div.lanes', {}, lanes)), renderSidebar(b.items))].filter(Boolean) as HTMLElement[]),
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
    h('div.card-head', {}, dot(s.status), name, s.external ? h('span.tag', { text: 'external', title: 'Started outside Cockpit' }) : null),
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
  const ok = await confirmBox('Session outside Cockpit', `“${s.name}” runs outside Cockpit. Resume it in a Cockpit tab?`, 'Resume in Cockpit');
  if (ok) actions.opened(await api.resume(s.id));
}

// ---------- sidebar: work items, one active per repo and branch (WIP-1) ----------

function renderSidebar(items: ItemView[]): HTMLElement {
  const groups = new Map<string, ItemView[]>();
  for (const i of items) {
    const k = `${i.repo.toLowerCase()}|${i.branch}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  const body = [...groups.values()].map((list) => {
    const active = list.filter((i) => i.status === 'active');
    const backlog = list.filter((i) => i.status === 'backlog');
    const crowded = active.filter((i) => i.crowdedBy.length > 0);
    return h(
      'section.item-group',
      {},
      h('h4', { title: list[0].repo }, h('span', { text: base(list[0].repo) }), h('span.muted', { text: ` · ${list[0].branch || 'no branch'}` })),
      crowded.length
        ? h('div.wip-warn', {
            text: `${crowded.length} work items active on ${list[0].branch || 'this branch'}. Their specs drift apart: keep one, park the rest.`,
          })
        : null,
      active.length === 0 ? h('div.muted.small.slot-free', { text: 'Nothing active on this branch.' }) : null,
      active.map(renderItem),
      backlog.length ? h('details.backlog', { open: active.length === 0 }, h('summary', { text: `Backlog (${backlog.length})` }), backlog.map(renderItem)) : null,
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
      h('button.mini', { text: 'existing', title: 'Add work items from .work folders', onclick: () => existingDialog() }),
    ),
    items.length === 0 ? h('p.muted.small', { text: 'No work items. Sessions don’t need one; make one when a task needs a spec and phases.' }) : null,
    body,
  );
}

const stop = (fn: () => unknown) => (e: MouseEvent) => {
  e.stopPropagation();
  void fn();
};

function renderItem(item: ItemView): HTMLElement {
  const el = h(
    'article.item',
    { class: item.status, 'data-id': item.id, 'data-key': item.key, tabindex: 0 },
    h(
      'div.card-head',
      {},
      h('span.key', { text: item.key }),
      h('span.title', { text: item.title, title: item.title }),
      h('button.icon', { text: '▤', title: 'Docs', onclick: stop(() => actions.openDocsTab(item.id)) }),
      h('button.icon.cancel', { text: '✕', title: 'Cancel work item (restorable from the archive)', onclick: stop(() => cancelCard(item)) }),
      h('button.icon', { text: '⋯', title: 'Details: steps, log, phases', onclick: stop(() => actions.openDetail(item.id)) }),
    ),
    h(
      'div.card-meta',
      {},
      h('span', { text: item.track }),
      ' · ',
      h('span.phase', { text: item.phase }),
      progress(item),
      item.sessions.length ? h('span.item-sessions', { title: item.sessions.map((s) => `${s.name} · ${s.status}`).join('\n') }, item.sessions.map((s) => dot(s.status))) : null,
    ),
    item.status === 'backlog'
      ? h('div.next', {}, h('span.next-label', { text: 'waiting' }), h('span.next-actions', {}, h('button.mini.primary', { text: 'start', title: 'Make it the active work item on its branch', onclick: stop(() => ensureActive(item)) })))
      : nextLine(item),
  );
  el.addEventListener('click', () => actions.openDetail(item.id));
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
 * WIP-1: work on an item only while it is the one active item on its branch. If others hold
 * the branch, one confirm parks them (phase and docs stay) and starts this one.
 */
export async function ensureActive(item: Pick<ItemView, 'id' | 'key' | 'branch' | 'status' | 'crowdedBy'>): Promise<boolean> {
  if (item.status === 'active' && item.crowdedBy.length === 0) return true;
  const r = await api.activate(item.id);
  if (r.ok) return true;
  const keys = r.blockers.map((id) => cardOf(id)?.key ?? id);
  const names = keys.join(', ');
  const ok = await confirmBox(
    'One work item per branch',
    `${names} ${keys.length === 1 ? 'is' : 'are'} active on ${item.branch || 'this branch'}. Specs written side by side on one branch drift apart. Park ${names} (phase, docs and log stay) and start ${item.key}?`,
    `Park and start ${item.key}`,
  );
  if (!ok) return false;
  const done = (await api.activate(item.id, true)).ok;
  if (done) toast(`${item.key} is active. Parked: ${names}.`);
  return done;
}

function nextLine(item: ItemView): HTMLElement | null {
  const n = item.next;
  if (!n) return null;
  const guarded = (fn: () => Promise<unknown>) => stop(async () => (await ensureActive(item)) && fn());
  const buttons: HTMLElement[] = [];
  if (n.kind === 'skill') buttons.push(h('button.mini.primary', { text: 'start', title: n.command, onclick: guarded(async () => actions.opened(await api.startStep(item.id))) }));
  if (n.kind === 'tool') buttons.push(h('button.mini.primary', { text: `run ${n.command}`, onclick: guarded(async () => actions.opened(await api.runTool(item.id))) }));
  if (n.kind !== 'done' && n.kind !== 'unknown') buttons.push(h('button.mini', { text: '✓ phase done', title: `Mark ${item.phase} done (one click; you can add a note after)`, onclick: stop(() => phaseDone(item)) }));
  if (n.kind === 'done') buttons.push(h('button.mini.primary', { text: 'archive', onclick: stop(() => archiveCard(item)) }));
  if (item.hasHandoff && n.kind !== 'done') buttons.push(h('button.mini', { text: 'continue', title: `Fresh session with /continue ${item.key}`, onclick: guarded(async () => actions.opened(await api.continueItem(item.id))) }));
  if (n.kind !== 'done') buttons.push(h('button.mini', { text: 'park', title: 'Back to the backlog: frees the branch, phase and docs stay', onclick: stop(() => api.park(item.id)) }));
  return h('div.next', {}, h('span.next-label', { text: n.label, title: n.kind === 'skill' ? n.command : n.label }), h('span.next-actions', {}, buttons));
}

export async function phaseDone(card: Pick<ItemView, 'id' | 'key' | 'phase' | 'phases'>): Promise<void> {
  const from = card.phase;
  if (!(await api.phaseDone(card.id))) return;
  // The board push may not have arrived yet: the next phase comes from the card's own track.
  const i = card.phases.indexOf(from ?? '');
  const next = i >= 0 ? card.phases[i + 1] : undefined;
  const input = h('input.note', { type: 'text', placeholder: 'Note (optional)' });
  const box = h('div', {}, h('div', { text: `${card.key}: ${from} done${next ? ` → ${next}` : ''}.` }), input);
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

/** One segment per phase: done, now, to come. */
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
