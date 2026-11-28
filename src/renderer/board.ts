import { clickTarget, LANE_TITLE, LANES, type Lane } from '../core/board';
import type { CardView, SessionView } from '../core/store';
import { actions } from './actions';
import { existingDialog, folderPicker, intakeDialog } from './dialogs';
import { $, api, dot, h } from './dom';
import { state } from './state';
import { confirmBox, promptBox, toast } from './ui';

const DRAG_TYPE = 'application/x-cockpit-card';

export function renderBoard(): void {
  const root = $('board-view');
  const b = state.board;
  const banner = b.workflowError
    ? h('div.banner', {}, h('strong', { text: 'Workflow file: ' }), b.workflowError, ' · The last good version stays active. ', h('button.link', { onclick: () => api.openWorkflow(), text: 'Open workflow.yaml' }))
    : null;
  const lanes = LANES.map((lane) => renderLane(lane, b.cards.filter((c) => c.lane === lane)));
  const empty =
    b.cards.length === 0
      ? h(
          'div.board-empty',
          {},
          h('p', { text: 'Nothing on the board yet.' }),
          h('p.muted', { text: 'Every Claude session shows up here by itself. A work item starts from a prompt, a ticket, or nothing; existing ones come from their .work folder.' }),
          h(
            'div.empty-actions',
            {},
            h('button.primary', { text: 'Add existing work items', onclick: () => existingDialog() }),
            h('button', { text: 'New work item', onclick: () => intakeDialog() }),
            h('button', { text: 'New Claude tab', onclick: () => folderPicker('claude') }),
          ),
        )
      : null;
  root.replaceChildren(...([banner, empty, h("div.lanes", {}, lanes)].filter(Boolean) as HTMLElement[]));
}

function renderLane(lane: Lane, cards: CardView[]): HTMLElement {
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
    if (!id || (e.target as HTMLElement).closest('.card.item.drop-attach')) return;
    e.preventDefault();
    void api.moveCard(id, lane);
  });
  return el;
}

function sessionRow(s: SessionView): HTMLElement {
  const name = h('span.s-name', { text: s.name, title: `${s.name}\n${s.cwd}${s.message ? `\n${s.message}` : ''}\nDouble-click to rename` });
  name.addEventListener('dblclick', async (e) => {
    e.stopPropagation();
    const n = await promptBox('Rename step', 'Step name', s.name);
    if (n !== null) await api.rename(s.id, n);
  });
  return h(
    'li.session',
    {
      onclick: (e: MouseEvent) => {
        e.stopPropagation();
        void openSession(s);
      },
    },
    dot(s.status),
    name,
    s.external ? h('span.tag', { text: 'external', title: 'Started outside Cockpit' }) : null,
  );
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

function nextLine(card: CardView): HTMLElement | null {
  if (card.kind !== 'item' || !card.next) return null;
  const n = card.next;
  const stop = (fn: () => unknown) => (e: MouseEvent) => {
    e.stopPropagation();
    void fn();
  };
  const done = h('button.mini', { text: '✓ phase done', title: `Mark ${card.phase} done (one click; you can add a note after)`, onclick: stop(() => phaseDone(card)) });
  const buttons: HTMLElement[] = [];
  if (n.kind === 'skill') buttons.push(h('button.mini.primary', { text: 'start', title: n.command, onclick: stop(async () => actions.opened(await api.startStep(card.id))) }));
  if (n.kind === 'tool') buttons.push(h('button.mini.primary', { text: `run ${n.command}`, onclick: stop(async () => actions.opened(await api.runTool(card.id))) }));
  if (n.kind !== 'done' && n.kind !== 'unknown') buttons.push(done);
  if (n.kind === 'done') buttons.push(h('button.mini.primary', { text: 'archive', onclick: stop(() => archiveCard(card)) }));
  if (card.hasHandoff && n.kind !== 'done') buttons.push(h('button.mini', { text: 'continue', title: `Fresh session with /continue ${card.key}`, onclick: stop(async () => actions.opened(await api.continueItem(card.id))) }));
  return h('div.next', {}, h('span.next-label', { text: n.label, title: n.kind === 'skill' ? n.command : n.label }), h('span.next-actions', {}, buttons));
}

export async function phaseDone(card: CardView): Promise<void> {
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

async function archiveCard(card: CardView): Promise<void> {
  if (await api.archive(card.id)) toast(`${card.key} archived. Open the archive to restore it.`);
}

/** One segment per phase: done, now, to come. */
function progress(card: CardView): HTMLElement | null {
  if (card.phases.length === 0) return null;
  const cur = card.phase === 'done' ? card.phases.length : card.phases.indexOf(card.phase ?? '');
  const n = Math.min(Math.max(cur, 0), card.phases.length);
  return h(
    'span.progress',
    { title: [...card.phases.map((p, i) => `${i < cur ? '✓' : i === cur ? '●' : '○'} ${p}`), ...(card.phase === 'done' ? ['✓ all done'] : [])].join('\n') },
    card.phases.map((_, i) => h('i', { class: i < cur ? 'done' : i === cur ? 'now' : '' })),
    h('span.progress-n', { text: `${n}/${card.phases.length}` }),
  );
}

function renderCard(card: CardView): HTMLElement {
  const el = h(
    'article.card',
    { class: card.kind, draggable: 'true', 'data-id': card.id, 'data-key': card.key ?? '', tabindex: 0 },
    h(
      'div.card-head',
      {},
      card.key ? h('span.key', { text: card.key }) : h('span.key.adhoc', { text: 'ad hoc' }),
      h('span.title', { text: card.title, title: card.title }),
      card.kind === 'item'
        ? [
            h('button.icon', {
              text: '▤',
              title: 'Docs',
              onclick: (e: MouseEvent) => {
                e.stopPropagation();
                actions.openDocsTab(card.id);
              },
            }),
            h('button.icon', {
              text: '⋯',
              title: 'Details: steps, log, phases',
              onclick: (e: MouseEvent) => {
                e.stopPropagation();
                actions.openDetail(card.id);
              },
            }),
          ]
        : null,
    ),
    card.kind === 'item'
      ? h('div.card-meta', {}, h('span', { text: card.track ?? '' }), ' · ', h('span.phase', { text: card.phase ?? '' }), progress(card))
      : h('div.card-meta', { title: card.repo, text: card.repo }),
    card.sessions.length ? h('ul.sessions', {}, card.sessions.map((s) => sessionRow(s))) : null,
    nextLine(card),
  );
  el.addEventListener('click', () => void onCardClick(card));
  el.addEventListener('keydown', (e) => e.key === 'Enter' && void onCardClick(card));
  el.addEventListener('dragstart', (e) => {
    e.dataTransfer?.setData(DRAG_TYPE, card.id);
    if (card.kind === 'adhoc') e.dataTransfer?.setData('application/x-cockpit-session', card.sessions[0]?.id ?? '');
    el.classList.add('dragging');
  });
  el.addEventListener('dragend', () => el.classList.remove('dragging'));
  if (card.kind === 'item') {
    // SES-5: drop an ad-hoc session onto a work item to attach it.
    el.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('application/x-cockpit-session')) return;
      e.preventDefault();
      e.stopPropagation();
      el.classList.add('drop-attach');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-attach'));
    el.addEventListener('drop', (e) => {
      const session = e.dataTransfer?.getData('application/x-cockpit-session');
      el.classList.remove('drop-attach');
      if (!session) return;
      e.preventDefault();
      e.stopPropagation();
      void api.attach(session, card.id);
    });
  }
  return el;
}

async function onCardClick(card: CardView): Promise<void> {
  const own = new Map(card.sessions.filter((s) => s.tab).map((s) => [s.id, s.tab!]));
  const t = clickTarget(card.sessions, state.focusOrder, own);
  if (t.kind === 'tab') actions.activate(t.tab);
  else if (t.kind === 'resume') await openSession(card.sessions.find((s) => s.id === t.session)!);
  else if (card.kind === 'item') actions.openDetail(card.id);
}
