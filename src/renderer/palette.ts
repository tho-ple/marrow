import { actions } from './actions';
import { folderPicker, newSpecDialog, openDialog, settingsDialog } from './dialogs';
import { api, h } from './dom';
import { allSessions } from './entries';
import { icon, type IconName } from './icons';
import { CHANGES, type Pane } from './pane';
import { state } from './state';
import { modal } from './ui';
import { usageDialog } from './usage';
import { workflowEditor } from './workflows';

interface Hit {
  key: string;
  text: string;
  what: string;
  go: () => void;
  ic?: IconName;
}

/** The icon of a hit, by what it is (t3code shows one in front of every palette row). */
const iconOf = (x: Hit): IconName =>
  x.ic ?? (x.what.startsWith('spec') || x.what.startsWith('parked') ? 'spec' : x.text === 'overview' ? 'overview' : x.text === 'changes' ? 'changes' : x.what.startsWith('artifact') ? 'file' : x.what.startsWith('shell') ? 'terminal' : x.what.startsWith('session') ? 'chat' : 'chevron');

/** IDE-7: search everywhere (Ctrl+K): specs, their artifacts, sessions and the main commands. */
export function palette(pane: Pane): void {
  if (document.querySelector('.palette')) return;
  const input = h('input.palette-q', { type: 'text', placeholder: 'Search specs, artifacts, sessions, commands…', autofocus: true, spellcheck: false }) as HTMLInputElement;
  const field = h('div.palette-field', {}, icon('search', 16), input);
  const list = h('ul.palette-list', { role: 'listbox' });
  const hits: Hit[] = [];
  for (const it of state.board.items) {
    hits.push({ key: it.key, text: it.title, what: `spec · ${it.phase}`, go: () => actions.select({ kind: 'item', id: it.id }) });
    hits.push({ key: it.key, text: 'overview', what: 'artifact', go: () => actions.openArtifact(it.id, '#overview') });
    hits.push({ key: it.key, text: 'changes', what: 'artifact', go: () => actions.openArtifact(it.id, CHANGES) });
  }
  for (const p of state.board.parked) hits.push({ key: p.key, text: p.title, what: `parked · stopped in ${p.phase}`, go: () => void openDialog() });
  for (const s of allSessions()) {
    const key = s.item ? (state.board.items.find((i) => i.id === s.item)?.key ?? '') : '';
    hits.push({ key, text: s.name, what: `${s.kind === 'shell' ? 'shell' : 'session'}${s.item ? '' : ' without a spec'}`, go: () => actions.showSession(s) });
  }
  const cmd = (text: string, go: () => void, ic: IconName = 'chevron') => hits.push({ key: '', text, what: 'command', go, ic });
  cmd('New spec…', () => newSpecDialog(), 'pen');
  cmd('Open… (parked, spec-kit, closed sessions)', () => void openDialog(), 'folder');
  cmd('New Claude session without a spec', () => folderPicker('claude'), 'chat');
  cmd('New shell', () => folderPicker('shell'), 'terminal');
  cmd('Edit workflows', () => void workflowEditor());
  cmd('Usage details', () => void usageDialog());
  cmd('Settings', () => void settingsDialog(), 'settings');

  // Docs of every spec, listed once the palette is open (one call per spec, in parallel).
  void Promise.all(
    state.board.items.map(async (it) => {
      const docs = it.id === pane.item ? pane.docList() : await api.paneDocs(it.id);
      for (const d of docs) hits.push({ key: it.key, text: d.rel.startsWith('specs/') ? d.rel.split('/').slice(1).join('/') : `${d.name}.md`, what: d.changed ? 'artifact · new' : 'artifact', go: () => actions.openArtifact(it.id, d.rel) });
    }),
  ).then(() => draw());

  let sel = 0;
  let shown: Hit[] = [];
  const draw = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = hits.filter((x) => words.every((w) => `${x.key} ${x.text} ${x.what}`.toLowerCase().includes(w))).slice(0, 60);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    list.replaceChildren(
      ...shown.map((x, i) =>
        h('li', { class: i === sel ? 'sel' : '', role: 'option', onmousedown: (e: MouseEvent) => (e.preventDefault(), go(x)) }, h('span.p-ic', {}, icon(iconOf(x), 14)), x.key ? h('span.p-key', { text: x.key }) : null, h('span.p-text', { text: x.text }), h('span.p-what', { text: x.what })),
      ),
    );
    if (shown.length === 0) list.append(h('li.muted', { text: 'Nothing found.' }));
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  };
  const go = (x: Hit) => {
    close();
    x.go();
  };
  input.addEventListener('input', () => ((sel = 0), draw()));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') sel = Math.min(sel + 1, shown.length - 1);
    else if (e.key === 'ArrowUp') sel = Math.max(sel - 1, 0);
    else if (e.key === 'Enter' && shown[sel]) return go(shown[sel]);
    else return;
    e.preventDefault();
    draw();
  });
  const foot = h('div.palette-foot', {}, h('span', {}, h('kbd', { text: '↑↓' }), ' move'), h('span', {}, h('kbd', { text: 'Enter' }), ' open'), h('span', {}, h('kbd', { text: 'Esc' }), ' close'));
  const close = modal('Search', h('div.palette', {}, field, list, foot), { bare: true });
  draw();
}
