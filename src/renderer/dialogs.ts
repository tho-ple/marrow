import type { ItemView } from '../core/store';
import type { ExistingItem, ProjectFolder } from '../shared/api';
import { actions } from './actions';
import { api, dot, h, relTime } from './dom';
import { ensureActive } from './board';
import { state } from './state';
import { confirmBox, modal, toast } from './ui';

// ---------- folder picker (TERM-1, TERM-2) ----------

export function folderPicker(kind: 'claude' | 'shell'): void {
  const filter = h('input', { type: 'text', placeholder: 'Filter folders…', autofocus: true });
  const list = h('ul.pick-list');
  let folders: ProjectFolder[] = [];
  let selected = 0;
  // WIP-1: a new session joins the folder's active work item, unless I untick it.
  const join = h('input', { type: 'checkbox', checked: true });
  const joinText = h('span');
  const joinRow = h('label.check.join', {}, join, ' ', joinText);
  const norm = (p: string) => p.toLowerCase().replace(/[\\/]+$/, '');
  const activeIn = (f: ProjectFolder | undefined) =>
    f ? state.board.items.find((i) => i.status === 'active' && i.phase !== 'done' && norm(i.repo) === norm(f.path)) : undefined;
  const open = async (f: ProjectFolder | undefined) => {
    if (!f) return;
    close();
    const item = activeIn(f);
    if (kind === 'claude') actions.opened(await api.openClaude({ cwd: f.path, item: item && join.checked ? item.id : null }));
    else actions.opened(await api.openShell(f.path));
  };
  const render = () => {
    list.replaceChildren(
      ...folders.map((f, i) => {
        const item = kind === 'claude' ? activeIn(f) : undefined;
        return h(
          'li',
          { class: i === selected ? 'sel' : '', onclick: () => void open(f), title: f.path },
          h('span', { text: f.name }),
          item ? h('span.tag', { text: item.key, title: `Active work item: ${item.title}` }) : null,
          h('span.muted', { text: f.path }),
        );
      }),
    );
    if (folders.length === 0) list.append(h('li.muted', { text: 'No folder matches.' }));
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    const item = kind === 'claude' ? activeIn(folders[selected]) : undefined;
    joinRow.classList.toggle('hidden', !item);
    if (item) joinText.textContent = `join ${item.key} “${item.title}” (the folder’s active work item)`;
  };
  const load = async () => {
    folders = await api.projects(filter.value);
    selected = 0;
    render();
  };
  filter.addEventListener('input', () => void load());
  filter.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      selected = Math.min(selected + 1, folders.length - 1);
      render();
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      selected = Math.max(selected - 1, 0);
      render();
      e.preventDefault();
    } else if (e.key === 'Enter') void open(folders[selected]);
  });
  const body = h(
    'div.form.picker',
    {},
    filter,
    list,
    joinRow,
    h('div.actions', {}, h('span.muted.small', { text: 'Enter opens the selected folder.' }), h('span.spacer'), h('button.primary', { text: kind === 'claude' ? 'Open Claude' : 'Open shell', onclick: () => void open(folders[selected]) })),
  );
  const close = modal(kind === 'claude' ? 'New session' : 'New shell tab', body);
  void load();
}

// ---------- new or existing work item (FLOW-1, FLOW-2) ----------

/**
 * One dialog for both: pick a work item that already has a .work folder, or start a new one
 * with or without a prompt. Where the text comes from (Jira, a note, nothing) doesn't matter.
 */
export function intakeDialog(start: 'new' | 'existing' = 'new'): void {
  const tabNew = h('button.seg', { text: 'New' });
  const tabExisting = h('button.seg', { text: 'Existing' });
  const paneNew = h('div.form.intake');
  const paneExisting = h('div.form');
  const show = (which: 'new' | 'existing') => {
    tabNew.classList.toggle('active', which === 'new');
    tabExisting.classList.toggle('active', which === 'existing');
    paneNew.classList.toggle('hidden', which !== 'new');
    paneExisting.classList.toggle('hidden', which !== 'existing');
    if (which === 'new') text.focus();
  };
  tabNew.onclick = () => show('new');
  tabExisting.onclick = () => show('existing');

  // --- new ---
  const text = h('textarea.intake-text', { rows: 8, placeholder: 'Optional. A prompt, a note, a pasted Jira ticket, or nothing.' });
  const title = h('input', { type: 'text', placeholder: 'Title (taken from the text when empty)' });
  const keyLine = h('div.preview.muted', { text: 'Choose a repo.' });
  const repoFilter = h('input', { type: 'text', placeholder: 'Filter repos…' });
  const repoList = h('ul.pick-list.short');
  // Tracks as buttons, not a dropdown: all choices visible, one click.
  const track = { value: state.board.tracks[0]?.id ?? '' };
  const trackBtns = h('div.track-choice', { role: 'radiogroup', 'aria-label': 'Track' });
  const pickTrack = (id: string) => {
    track.value = id;
    for (const b of trackBtns.children) {
      const on = (b as HTMLElement).dataset.track === id;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    }
  };
  const suggest = h('button.link', { text: 'Ask Claude', title: 'Claude suggests a track (runs claude -p)' });
  const suggestion = h('span.muted.small');
  const gitignore = h('input', { type: 'checkbox', checked: true });
  const error = h('p.error.hidden');
  let repo: ProjectFolder | null = null;
  let repos: ProjectFolder[] = [];

  for (const t of state.board.tracks) {
    trackBtns.append(h('button.track-btn', { type: 'button', role: 'radio', 'data-track': t.id, text: t.id, title: t.phases.join(' → '), onclick: () => pickTrack(t.id) }));
  }
  pickTrack(track.value);

  let t: number | undefined;
  const preview = () => {
    clearTimeout(t);
    t = window.setTimeout(async () => {
      if (!repo) {
        keyLine.textContent = 'Choose a repo.';
        return;
      }
      const p = await api.previewIntake(repo.path, text.value, title.value);
      if (!p) return;
      keyLine.replaceChildren(h('strong', { text: p.key }), ` · ${p.title}`, ...(p.fromJira ? [' ', h('span.tag', { text: 'Jira' })] : []));
      keyLine.classList.remove('muted');
      if (!title.value) title.placeholder = p.title === p.key ? 'Title (optional)' : p.title;
    }, 150);
  };
  const renderRepos = () => {
    repoList.replaceChildren(
      ...repos.map((r) =>
        h('li', {
          class: repo?.path === r.path ? 'sel' : '',
          title: r.path,
          text: r.name,
          onclick: () => {
            repo = r;
            renderRepos();
            preview();
          },
        }),
      ),
    );
  };
  const loadRepos = async () => {
    repos = await api.projects(repoFilter.value);
    if (repos.length === 1) repo = repos[0];
    renderRepos();
    preview();
  };
  repoFilter.addEventListener('input', () => void loadRepos());
  text.addEventListener('input', preview);
  title.addEventListener('input', preview);
  suggest.addEventListener('click', async () => {
    suggestion.textContent = 'asking…';
    suggest.setAttribute('disabled', '');
    const s = await api.suggestTrack(`${title.value}\n${text.value}`);
    suggest.removeAttribute('disabled');
    suggestion.textContent = s ? `Claude suggests: ${s}` : 'No suggestion.';
    if (s) pickTrack(s);
  });

  const create = async (andStart: boolean) => {
    error.classList.add('hidden');
    if (!repo) {
      error.textContent = 'Choose the repo.';
      error.classList.remove('hidden');
      return;
    }
    const r = await api.intake({ text: text.value, title: title.value, repo: repo.path, track: track.value, gitignore: gitignore.checked });
    if (!r.ok || !r.item) {
      error.textContent = r.error ?? 'Could not create the work item.';
      error.classList.remove('hidden');
      return;
    }
    close();
    if (!andStart) {
      toast(r.status === 'backlog' ? `${r.key} created in the backlog: another work item is active on this branch.` : `${r.key} created.`);
      return;
    }
    // The phase skill reads ticket.md; a phase without a skill starts with the text itself.
    await actions.refreshBoard();
    const card = state.board.items.find((c) => c.id === r.item);
    if (card && !(await ensureActive(card))) {
      toast(`${r.key} waits in the backlog.`);
      return;
    }
    const prompt = card?.next?.kind === 'skill' ? undefined : text.value.trim() || undefined;
    actions.opened(await api.startStep(r.item, prompt));
  };

  paneNew.append(
    h('label', {}, 'Repo', repoFilter, repoList),
    h('div.field', {}, h('span.field-label', { text: 'Track' }), h('div.row', {}, trackBtns, suggest, suggestion)),
    h('label', {}, 'Prompt or ticket', text),
    h('label', {}, 'Title', title),
    keyLine,
    h('label.check', {}, gitignore, ' keep .work/ out of git (adds it to .gitignore)'),
    error,
    h(
      'div.actions',
      {},
      h('span.spacer'),
      h('button', { text: 'Create', title: 'Put it on the board, start nothing', onclick: () => void create(false) }),
      h('button.primary', { text: 'Create and start', title: 'Start the first phase in a Claude tab', onclick: () => void create(true) }),
    ),
  );

  // --- existing ---
  const list = h('ul.plain', {}, h('li.muted', { text: 'Looking for .work folders…' }));
  paneExisting.append(h('p.muted', { text: 'Work items in the .work folders of your projects that are not on the board yet.' }), list);
  void api.scanExisting().then((found: ExistingItem[]) => {
    tabExisting.textContent = `Existing (${found.length})`;
    list.replaceChildren(
      ...found.map((e) =>
        h(
          'li.row',
          {},
          h('div.grow', {}, h('strong', { text: e.key }), ` ${e.title}`, h('div.muted.small', { text: e.repo })),
          h('button.primary', {
            text: 'Add',
            onclick: async (ev: MouseEvent) => {
              (ev.target as HTMLButtonElement).replaceWith(h('span.muted', { text: 'added' }));
              await api.addExisting(e);
            },
          }),
        ),
      ),
    );
    if (found.length === 0) list.replaceChildren(h('li.muted', { text: 'None found: every work item is on the board already.' }));
  });

  const body = h('div', {}, h('div.segs', {}, tabNew, tabExisting), paneNew, paneExisting);
  const close = modal('Work item', body, { wide: true });
  show(start);
  void loadRepos();
}

export const existingDialog = () => intakeDialog('existing');

// ---------- detail (ATT-6, FLOW-6, FLOW-9) ----------

export async function detailDialog(item: string): Promise<void> {
  const d = await api.detail(item);
  if (!d) return;
  const card = state.board.items.find((c) => c.id === item);
  const tracks = state.board.tracks;
  const phases = tracks.find((t) => t.id === d.front.track)?.phases ?? [];

  const steps = h(
    'ul.steps',
    {},
    d.steps.length === 0 ? h('li.muted', { text: 'No steps yet.' }) : null,
    ...d.steps.map((s) => {
      const live = card?.sessions.find((x) => x.id === s.session);
      return h(
        'li',
        { class: s.live ? 'live' : 'closed' },
        s.live ? dot(s.status) : h('span.check', { text: '✓' }),
        h('span.s-name', { text: s.name }),
        h('span.muted.small', { text: `${s.phase ?? ''} · ${relTime(s.live ? s.startedAt : s.endedAt)}` }),
        h('span.spacer'),
        s.live && live?.tab ? h('button.mini', { text: 'go to tab', onclick: () => (close(), actions.activate(live.tab!)) }) : null,
        !s.live ? h('button.mini', { text: 'resume', title: 'claude --resume in its folder', onclick: async () => (close(), actions.opened(await api.resume(s.session))) }) : null,
        s.live ? h('button.mini', { text: 'detach', title: 'Make it an ad-hoc session again', onclick: async () => (await api.detach(s.session), close()) }) : null,
      );
    }),
  );

  const note = h('input', { type: 'text', placeholder: 'Note (optional)' });
  const phaseSel = h('select', {}, [...phases, 'done'].map((p) => h('option', { value: p, text: p, selected: p === d.front.phase })));
  const trackSel = h('select', {}, tracks.map((t) => h('option', { value: t.id, text: t.id, selected: t.id === d.front.track })));
  const moves = h(
    'div.moves',
    {},
    h('label', {}, 'Phase', phaseSel),
    h('button', { text: 'Move', onclick: async () => (await api.moveTo(item, phaseSel.value, note.value), close(), toast(`Moved to ${phaseSel.value}.`)) }),
    h('label', {}, 'Track', trackSel),
    h('button', { text: 'Switch track', onclick: async () => (await api.switchTrack(item, trackSel.value, note.value), close(), toast(`Switched to ${trackSel.value}.`)) }),
    note,
  );

  const log = h(
    'ol.log',
    {},
    ...d.log
      .slice()
      .reverse()
      .map((l) => h('li', {}, ...l.text.split('\n').flatMap((line, i) => (i ? [h('br'), line] : [line])))),
  );

  const body = h(
    'div.detail',
    {},
    h(
      'div.detail-meta',
      {},
      h('span', { text: `${d.front.track} · ${d.front.phase}` }),
      h('span.muted', { text: d.repo }),
      d.front.branch ? h('span.muted', { text: `branch ${d.front.branch} → ${d.front.base}` }) : null,
      h('span.spacer'),
      h('button', { text: 'Docs', onclick: () => (close(), actions.openDocsTab(item)) }),
      card?.canArchive ? h('button.primary', { text: 'Archive', onclick: async () => (await api.archive(item), close()) }) : null,
      card && !card.canArchive ? h('button.danger', { text: 'Cancel work item', onclick: async () => (await cancelCard(card)) && close() }) : null,
    ),
    h('h3', { text: 'Steps' }),
    steps,
    h('h3', { text: 'Move' }),
    moves,
    h('h3', { text: 'Log' }),
    log,
  );
  const close = modal(`${d.front.key} · ${d.front.title}`, body, { wide: true });
}

// ---------- cancel ----------

/** Cancel skips the workflow: any phase, one confirm, logged, restorable from the archive. */
export async function cancelCard(card: Pick<ItemView, 'id' | 'key' | 'title' | 'sessions'>): Promise<boolean> {
  const running = card.sessions.length ? ` Its ${card.sessions.length} running session${card.sessions.length === 1 ? '' : 's'} stay open as ad-hoc cards.` : '';
  const ok = await confirmBox('Cancel work item', `Cancel ${card.key} “${card.title}”? It leaves the board; you can restore it from the archive.${running}`, 'Cancel work item');
  if (!ok || !(await api.cancel(card.id))) return false;
  toast(`${card.key} cancelled. Open the archive to restore it.`);
  return true;
}

// ---------- archive (ATT-7) ----------

export async function archiveDialog(): Promise<void> {
  const a = await api.archiveView();
  const items = h(
    'ul.plain',
    {},
    a.items.length === 0 ? h('li.muted', { text: 'No archived work items.' }) : null,
    ...a.items
      .sort((x, y) => (y.archivedAt ?? '').localeCompare(x.archivedAt ?? ''))
      .map((i) =>
        h(
          'li.row',
          { 'data-id': i.id },
          h('div.grow', {}, h('strong', { text: i.key }), ` ${i.title}`, h('div.muted.small', { text: `${i.repo} · archived ${relTime(i.archivedAt)}` })),
          h('button', { text: 'Restore', onclick: async () => (await api.restore(i.id), close(), toast(`${i.key} is back on the board.`)) }),
        ),
      ),
  );
  const adhoc = h(
    'ul.plain',
    {},
    a.adhoc.length === 0 ? h('li.muted', { text: 'No closed ad-hoc sessions.' }) : null,
    ...a.adhoc.slice(0, 200).map((s) =>
      h(
        'li.row',
        {},
        h('div.grow', {}, h('span', { text: s.name }), h('div.muted.small', { text: `${s.cwd} · ended ${relTime(s.endedAt)}` })),
        h('button', { text: 'Resume', onclick: async () => (close(), actions.opened(await api.resume(s.id))) }),
      ),
    ),
  );
  const close = modal('Archive', h('div.archive', {}, h('h3', { text: 'Work items' }), items, h('h3', { text: 'Ad-hoc sessions' }), adhoc), { wide: true });
}

// ---------- settings ----------

export async function settingsDialog(): Promise<void> {
  const s = await api.settings();
  const root = h('input', { type: 'text', value: s.projectsRoot });
  const notify = h('input', { type: 'checkbox', checked: s.notify });
  const editor = h('input', { type: 'text', value: s.editor ?? '', placeholder: 'empty = Rider' });
  const found = h('span.muted.small');
  void api.editorName().then((n) => (found.textContent = n ? `Code links open in: ${n}` : 'No Rider found: set the editor (e.g. the path to rider64.exe or code).'));
  const body = h(
    'div.form',
    {},
    h('label', {}, 'Projects folder (for new tabs and repos)', root),
    h('label.check', {}, notify, ' Windows notification when a session needs input'),
    h('label', {}, 'Editor for code links (rider64.exe, code, …)', editor, found),
    h('div.row', {}, h('button', { text: 'Edit workflow.yaml', onclick: () => api.openWorkflow() })),
    h('div.actions', {}, h('span.spacer'), h('button.primary', { text: 'Save', onclick: async () => (await api.setSettings({ projectsRoot: root.value.trim(), notify: notify.checked, editor: editor.value.trim() }), close()) })),
  );
  const close = modal('Settings', body);
}
