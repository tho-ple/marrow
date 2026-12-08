import type { ItemView } from '../core/store';
import type { ProjectFolder, Settings } from '../shared/api';
import { actions } from './actions';
import { api, dot, h, relTime } from './dom';
import { loadDraft, saveDraft } from './drafts';
import { itemInFolder, resumeParked } from './itemActions';
import { state } from './state';
import { confirmBox, modal, toast } from './ui';
import { workflowEditor } from './workflows';

// ---------- folder picker (TERM-1, TERM-2) ----------

export function folderPicker(kind: 'claude' | 'shell'): void {
  const filter = h('input', { type: 'text', placeholder: 'Filter folders…', autofocus: true });
  const list = h('ul.pick-list');
  let folders: ProjectFolder[] = [];
  let selected = 0;
  // A new session joins the folder's work item (when there is just one), unless I untick it.
  const join = h('input', { type: 'checkbox', checked: false });
  const joinText = h('span');
  const joinRow = h('label.check.join', {}, join, ' ', joinText);
  const activeIn = (f: ProjectFolder | undefined) => (f ? itemInFolder(state.board.items, f.path) : undefined);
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
    if (item) joinText.textContent = `part of ${item.key} “${item.title}” (else it stays a session without a spec)`;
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
  const close = modal(kind === 'claude' ? 'New session without a spec' : 'New shell', body);
  void load();
}

// ---------- new spec (FLOW-1, FLOW-2, IDE-4) ----------

type StartWith = 'blank' | 'spec' | 'workflow';

/** What I typed into New spec and didn't create yet; closing the dialog keeps it. */
interface SpecDraft {
  text: string;
  title: string;
  folder: string;
  repo: { name: string; path: string; fresh: boolean } | null;
  start: StartWith;
  workflow: string;
  gitignore: boolean;
}
const SPEC_DRAFT = 'new-spec';
function specDraft(): SpecDraft | null {
  const v = loadDraft(SPEC_DRAFT) as Partial<SpecDraft> | null;
  if (!v || typeof v !== 'object') return null;
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  const r = v.repo;
  return {
    text: str(v.text),
    title: str(v.title),
    folder: str(v.folder),
    repo: r && typeof r.name === 'string' && typeof r.path === 'string' ? { name: r.name, path: r.path, fresh: r.fresh === true } : null,
    start: v.start === 'blank' || v.start === 'workflow' ? v.start : 'spec',
    workflow: str(v.workflow),
    gitignore: v.gitignore !== false,
  };
}

/**
 * A spec starts from a prompt (or nothing) in a folder: an existing repo, or a new name that
 * becomes a repo. How it starts is my pick: a plain session with the prompt, /spec first, or a
 * workflow. Create alone starts nothing.
 */
export function newSpecDialog(): void {
  // Two of them would share one draft.
  const there = document.querySelector<HTMLElement>('.intake .intake-text');
  if (there) return there.focus();
  const form = h('div.form.intake');
  const text = h('textarea.intake-text', { rows: 7, placeholder: 'The prompt. Or a note, a pasted Jira ticket, or nothing.' }) as HTMLTextAreaElement;
  const title = h('input.intake-title', { type: 'text', 'aria-label': 'Title', placeholder: 'Title (taken from the prompt when empty)' }) as HTMLInputElement;
  const keyLine = h('div.preview.muted', { text: 'Choose a folder.' });
  const folder = h('input', { type: 'text', placeholder: 'Folder: pick a repo or type a new name' }) as HTMLInputElement;
  const repoList = h('ul.pick-list.short');
  const gitignore = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const error = h('p.error.hidden');
  const wfSel = h('select.intake-start', {}) as HTMLSelectElement;
  let start: StartWith = 'spec';
  let root = '';
  let repo: { name: string; path: string; fresh: boolean } | null = null;
  let repos: ProjectFolder[] = [];

  const kept = specDraft();
  if (kept) {
    text.value = kept.text;
    title.value = kept.title;
    folder.value = kept.folder;
    repo = kept.repo;
    start = kept.start;
    gitignore.checked = kept.gitignore;
  }
  const keep = () => {
    const typed = text.value.trim() || title.value.trim() || folder.value.trim();
    // Picks alone are no work to lose.
    saveDraft(SPEC_DRAFT, typed ? ({ text: text.value, title: title.value, folder: folder.value, repo, start, workflow: wfSel.value, gitignore: gitignore.checked } satisfies SpecDraft) : null);
  };
  const clearKept = () => {
    for (const f of [text, title, folder]) f.value = '';
    repo = null;
    start = 'spec';
    gitignore.checked = true;
    keptNote.remove();
    keep();
    renderStart();
    void loadRepos();
    text.focus();
  };
  const keptNote = h('p.kept-note', {}, 'Kept from before.', h('button.link', { text: 'clear', title: 'Empty the form', onclick: clearKept }));

  const loadWorkflows = async () => {
    const files = (await api.workflows(repo && !repo.fresh ? repo.path : undefined)).filter((f) => f.wf);
    const picked = wfSel.value || kept?.workflow;
    wfSel.replaceChildren(...files.map((f) => h('option', { value: f.file, text: `${f.wf!.name} · ${f.autonomy}`, selected: f.file === picked })));
    if (files.length === 0) wfSel.append(h('option', { value: '', text: 'no workflows yet' }));
    renderStart();
  };

  let t: number | undefined;
  const preview = () => {
    clearTimeout(t);
    t = window.setTimeout(async () => {
      if (!repo) {
        keyLine.textContent = 'Choose a folder.';
        keyLine.classList.add('muted');
        return;
      }
      const p = await api.previewIntake(repo.path, text.value, title.value);
      if (!p) return;
      keyLine.replaceChildren(h('strong', { text: p.key }), ` · ${p.title}`, ...(p.fromJira ? [' ', h('span.tag', { text: 'Jira' })] : []), repo.fresh ? h('span.new-folder', { text: ` · new folder ${repo.path}, Marrow runs git init` }) : '');
      keyLine.classList.remove('muted');
      if (!title.value) title.placeholder = p.title === p.key ? 'Title (optional)' : p.title;
    }, 150);
  };
  const pick = (r: typeof repo) => {
    repo = r;
    renderRepos();
    preview();
    keep();
    void loadWorkflows();
  };
  const renderRepos = () => {
    const name = folder.value.trim();
    const exact = repos.some((r) => r.name.toLowerCase() === name.toLowerCase());
    const fresh = name && !exact && /^[\w.\- ]+$/.test(name) && root ? { name, path: `${root.replace(/[\\/]+$/, '')}\\${name}`, fresh: true } : null;
    repoList.replaceChildren(
      ...(fresh ? [h('li.fresh', { class: repo?.fresh && repo.path === fresh.path ? 'sel' : '', title: fresh.path, onclick: () => pick(fresh) }, h('span', { text: `+ new folder “${name}”` }), h('span.muted', { text: 'git init' }))] : []),
      ...repos.map((r) => h('li', { class: repo?.path === r.path ? 'sel' : '', title: r.path, onclick: () => pick({ ...r, fresh: false }) }, h('span', { text: r.name }), h('span.muted', { text: r.path }))),
    );
  };
  const loadRepos = async () => {
    repos = await api.projects(folder.value.trim());
    const name = folder.value.trim().toLowerCase();
    const hit = repos.find((r) => r.name.toLowerCase() === name) ?? (repos.length === 1 ? repos[0] : null);
    if (hit) repo = { ...hit, fresh: false };
    else if (repo && !repo.fresh && !repos.some((r) => r.path === repo!.path)) repo = null;
    renderRepos();
    preview();
    void loadWorkflows();
  };
  // The folder is looked up first; a dialog that is gone by then keeps what it kept.
  folder.addEventListener('input', () => void loadRepos().then(() => form.isConnected && keep()));
  text.addEventListener('input', preview);
  title.addEventListener('input', preview);
  for (const f of [text, title, folder]) f.addEventListener('input', keep);
  gitignore.addEventListener('change', keep);

  const card = (id: StartWith, head: string, body: string, extra?: HTMLElement) =>
    h('div.tpl', { 'data-start': id, tabindex: 0, onclick: () => ((start = id), renderStart(), keep()), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && ((start = id), renderStart(), keep()) }, h('b', { text: head }), h('span', { text: body }), extra ?? null);
  const startRow = h('div.templates');
  const renderStart = () => {
    startRow.replaceChildren(
      card('blank', 'Blank session', 'Just the prompt. The agent decides how to work and writes its own artifacts.'),
      card('spec', '/spec first', 'Agree on a spec.md before anything gets built.'),
      card(
        'workflow',
        'Workflow',
        'Steps and the checks you want to see; Marrow re-runs the checks.',
        h('div.tpl-wf', {}, wfSel, h('button.mini', { text: 'edit…', onclick: (e: MouseEvent) => (e.stopPropagation(), void workflowEditor({ repo: repo && !repo.fresh ? repo.path : undefined, onClose: () => void loadWorkflows() })) })),
      ),
    );
    for (const el of startRow.querySelectorAll<HTMLElement>('.tpl')) el.classList.toggle('on', el.dataset.start === start);
  };
  wfSel.addEventListener('click', (e) => e.stopPropagation());
  wfSel.addEventListener('change', () => ((start = 'workflow'), renderStart(), keep()));

  const create = async (andStart: boolean) => {
    error.classList.add('hidden');
    const fail = (msg: string) => {
      error.textContent = msg;
      error.classList.remove('hidden');
    };
    if (!repo) return fail('Choose a folder, or type a name for a new one.');
    if (andStart && start === 'workflow' && !wfSel.value) return fail('There is no workflow to start yet: edit… makes one.');
    const r = await api.intake({ text: text.value, title: title.value, repo: repo.path, gitignore: gitignore.checked });
    if (!r.ok || !r.item) return fail(r.error ?? 'Could not create the spec.');
    saveDraft(SPEC_DRAFT, null);
    close();
    await actions.refreshBoard();
    actions.select({ kind: 'item', id: r.item });
    if (!andStart) {
      toast(`${r.key} created. Nothing runs until you start a session.`);
      return;
    }
    if (start === 'workflow') return actions.opened(await api.runWorkflow(r.item, wfSel.value));
    if (start === 'blank') return actions.opened(await api.openClaude({ cwd: repo.path, item: r.item, prompt: text.value.trim() || undefined }));
    const tab = await api.startStep(r.item);
    if (tab) actions.opened(tab);
    else toast(`${r.key}: /spec needs a prompt or a ticket. Add one, then start it from the spec.`);
  };

  form.append(
    ...(kept ? [keptNote] : []),
    h('label', {}, 'Prompt', text),
    h('label', {}, 'Folder', folder, repoList),
    h('label', {}, 'Title', title),
    keyLine,
    h('div.label', {}, 'Start with', startRow),
    h('label.check', {}, gitignore, ' keep .work/ out of git (adds it to .gitignore)'),
    error,
    h(
      'div.actions',
      {},
      h('span.muted.small', { text: 'Nothing starts until you press Create and start.' }),
      h('span.spacer'),
      h('button', { text: 'Cancel', onclick: () => close() }),
      h('button', { text: 'Create', title: 'Put it in the explorer, start nothing', onclick: () => void create(false) }),
      h('button.primary', { text: 'Create and start', title: 'Start a session the way you picked', onclick: () => void create(true) }),
    ),
  );
  renderStart();
  const close = modal('New spec', form, { wide: true });
  void api.settings().then((st) => {
    root = st.projectsRoot;
    void loadRepos();
  });
  text.focus();
}

// ---------- detail (ATT-6) ----------

export async function detailDialog(item: string): Promise<void> {
  const d = await api.detail(item);
  if (!d) return;
  const card = state.board.items.find((c) => c.id === item);
  const phases = ['spec', 'work', 'done'];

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
        s.live && live?.tab ? h('button.mini', { text: 'go to session', onclick: () => (close(), actions.select({ kind: 'item', id: item })) }) : null,
        !s.live ? h('button.mini', { text: 'resume', title: 'claude --resume in its folder', onclick: async () => (close(), actions.opened(await api.resume(s.session))) }) : null,
        s.live ? h('button.mini', { text: 'detach', title: 'Make it an ad-hoc session again', onclick: async () => (await api.detach(s.session), close()) }) : null,
      );
    }),
  );

  const note = h('input', { type: 'text', placeholder: 'Note (optional)' });
  const phaseSel = h('select', {}, phases.map((p) => h('option', { value: p, text: p, selected: p === d.front.phase })));
  const moves = h(
    'div.moves',
    {},
    h('label', {}, 'Step', phaseSel),
    h('button', { text: 'Move', onclick: async () => (await api.moveTo(item, phaseSel.value, note.value), close(), toast(`Moved to ${phaseSel.value}.`)) }),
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
      h('span', { text: d.front.phase }),
      h('span.muted', { text: d.repo }),
      d.front.branch ? h('span.muted', { text: `branch ${d.front.branch} → ${d.front.base}` }) : null,
      h('span.spacer'),
      h('button', { text: 'Open spec', onclick: () => (close(), actions.select({ kind: 'item', id: item })) }),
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

/** Cancel: any step, one confirm, logged, restorable from the archive. */
export async function cancelCard(card: Pick<ItemView, 'id' | 'key' | 'title' | 'sessions'>): Promise<boolean> {
  const running = card.sessions.length ? ` Its ${card.sessions.length} running session${card.sessions.length === 1 ? '' : 's'} stay open as sessions without a spec.` : '';
  const ok = await confirmBox('Park spec', `Park ${card.key} “${card.title}”? It moves to Parked; Resume brings it back where it stopped.${running}`, 'Park');
  if (!ok || !(await api.cancel(card.id))) return false;
  toast(`${card.key} parked. Resume it from the quiet line or Open….`);
  return true;
}

// ---------- open (IDE-3, IDE-5, ATT-7) ----------

/** Everything I can pick up again: parked specs, spec-kit features, archived specs, closed sessions. */
export async function openDialog(): Promise<void> {
  const [a, found] = await Promise.all([api.archiveView(), api.specKitFeatures()]);
  const parkedIds = new Set(state.board.parked.map((p) => p.id));
  const row = (main: Array<HTMLElement | string>, ...buttons: Array<HTMLElement | null>) => h('li.row', {}, h('div.grow', {}, ...main), ...buttons);
  const parked = h(
    'ul.plain',
    {},
    state.board.parked.length === 0 ? h('li.muted', { text: 'Nothing parked.' }) : null,
    ...state.board.parked.map((p) =>
      row(
        [h('strong', { text: p.key }), ` ${p.title}`, h('div.muted.small', { text: `stopped in ${p.phase} · ${p.repo} · archived ${relTime(p.archivedAt)}` })],
        h('button.primary', {
          text: 'Resume',
          title: 'Back in the explorer, with a session that picks up where it stopped',
          onclick: async () => {
            close();
            const t = await resumeParked(p);
            await actions.refreshBoard();
            actions.select({ kind: 'item', id: p.id });
            actions.opened(t);
          },
        }),
        h('button', { text: '✓ Done', onclick: async () => (await api.parkedDone(p.id), close(), toast(`${p.key}: done.`)) }),
      ),
    ),
  );
  const kit = h(
    'ul.plain',
    {},
    found.length === 0 ? h('li.muted', { text: 'No spec-kit features found (repos with .specify/ and specs/ in your projects folder).' }) : null,
    ...found.map((f) =>
      row(
        [h('strong', { text: f.dir.replace(/^specs\//, '') }), ` ${f.title}`, h('div.muted.small', { text: `${f.repo} · ${f.note}` })],
        h('button.primary', {
          text: 'Open',
          title: 'Becomes a spec that reads its spec-kit folder; nothing starts',
          onclick: async () => {
            const r = await api.openSpecKit(f.repo, f.dir);
            if (!r.ok || !r.item) return toast(r.error ?? 'Could not open it.');
            close();
            await actions.refreshBoard();
            actions.select({ kind: 'item', id: r.item });
            toast(`${r.key} opened from spec-kit. Start a session when you want.`);
          },
        }),
      ),
    ),
  );
  const archived = a.items.filter((i) => !parkedIds.has(i.id));
  const done = h(
    'ul.plain',
    {},
    archived.length === 0 ? h('li.muted', { text: 'No archived specs.' }) : null,
    ...archived
      .sort((x, y) => (y.archivedAt ?? '').localeCompare(x.archivedAt ?? ''))
      .slice(0, 100)
      .map((i) => row([h('strong', { text: i.key }), ` ${i.title}`, h('div.muted.small', { text: `${i.repo} · archived ${relTime(i.archivedAt)}` })], h('button', { text: 'Restore', onclick: async () => (await api.restore(i.id), close(), toast(`${i.key} is back.`)) }))),
  );
  const adhoc = h(
    'ul.plain',
    {},
    a.adhoc.length === 0 ? h('li.muted', { text: 'No closed sessions.' }) : null,
    ...a.adhoc.slice(0, 100).map((s) => row([h('span', { text: s.name }), h('div.muted.small', { text: `${s.cwd} · ended ${relTime(s.endedAt)}` })], h('button', { text: 'Resume', onclick: async () => (close(), actions.opened(await api.resume(s.id))) }))),
  );
  const close = modal(
    'Open',
    h(
      'div.archive',
      {},
      h('h3', { text: 'Parked specs' }),
      parked,
      h('h3', { text: 'Spec-kit features' }),
      kit,
      h('h3', { text: 'Archived specs' }),
      done,
      h('h3', { text: 'Closed sessions' }),
      adhoc,
      h('div.actions', {}, h('span.muted.small', { text: 'New .work/ folders show up by themselves.' }), h('span.spacer'), h('button', { text: 'Look again', onclick: async () => (await api.discover(), close(), void openDialog()) })),
    ),
    { wide: true },
  );
}

// ---------- settings ----------

export async function settingsDialog(): Promise<void> {
  const s = await api.settings();
  const root = h('input', { type: 'text', value: s.projectsRoot });
  const notify = h('input', { type: 'checkbox', checked: s.notify });
  // "Open with", as in Windows: ask each time, or always one app.
  const editor = h('select.open-with-default', { 'aria-label': 'Open code files with' }, h('option', { value: '', text: 'Ask every time' })) as HTMLSelectElement;
  const other = h('button', {
    text: 'Other app…',
    onclick: async () => {
      const a = await api.pickEditor();
      if (!a) return;
      if (![...editor.options].some((o) => o.value === a.cmd)) editor.append(h('option', { value: a.cmd, text: a.name, title: a.cmd }));
      editor.value = a.cmd;
    },
  });
  void api.editorApps().then((apps) => {
    editor.append(...apps.map((a) => h('option', { value: a.cmd, text: a.name, title: a.cmd === 'system' ? 'The app Windows opens the file type with' : a.cmd })));
    editor.value = s.editor ?? '';
  });
  const wip = h('input', { type: 'number', min: 1, max: 20, value: s.wipLimit ?? 3 }) as HTMLInputElement;
  const ui = h('select', {}, h('option', { value: 'chat', text: 'Chat (like t3code)' }), h('option', { value: 'terminal', text: 'Terminal (Claude Code’s own screen)' })) as HTMLSelectElement;
  ui.value = s.sessionUi ?? 'chat';
  const mode = h('select.start-mode', { 'aria-label': 'New Claude sessions start in' }, h('option', { value: 'auto', text: 'Auto: Claude asks only when unsure' }), h('option', { value: 'default', text: 'Ask first' }), h('option', { value: 'acceptEdits', text: 'Accept edits' }), h('option', { value: 'plan', text: 'Plan' })) as HTMLSelectElement;
  mode.value = s.startMode ?? 'auto';
  const body = h(
    'div.form',
    {},
    h('label', {}, 'Projects folder (for new tabs and repos)', root),
    h('label.check', {}, notify, ' Windows notification when a session needs input'),
    h('label', {}, 'Open code files with', h('div.row', {}, editor, other), h('span.muted.small', { text: 'For ↗ in Changes and code links in docs. ▾ or right-click opens with another app once.' })),
    h('label', {}, 'Work in progress limit (specs and sessions asking or working)', wip),
    h('label', {}, 'New Claude sessions start in', mode, h('span.muted.small', { text: 'Auto: a check by Claude lets safe steps through and asks you about the rest. Where your plan has no auto mode, Claude asks first.' })),
    h('label', {}, 'New Claude sessions open as', ui, h('span.muted.small', { text: 'A chat can always go on in a terminal, with the same session.' })),
    h('div.actions', {}, h('span.spacer'), h('button.primary', { text: 'Save', onclick: async () => (await api.setSettings({ projectsRoot: root.value.trim(), notify: notify.checked, editor: editor.value.trim(), wipLimit: Math.max(1, Number(wip.value) || 3), sessionUi: ui.value as 'chat' | 'terminal', startMode: mode.value as Settings['startMode'] }), (state.wipLimit = Math.max(1, Number(wip.value) || 3)), void actions.refreshBoard(), close()) })),
  );
  const close = modal('Settings', body);
}
