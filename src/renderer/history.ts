import { diffBox } from './chat';
import { api, h } from './dom';
import { sanitize } from './sanitize';
import { modal, toast } from './ui';

const when = (iso: string) => {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `Today ${time}` : `${d.toLocaleDateString([], { day: '2-digit', month: '2-digit', year: 'numeric' })} ${time}`;
};

/** HIST-1: the versions of an artifact, what changed since each, and one button to go back. */
export async function historyDialog(item: string, rel: string): Promise<void> {
  const { versions, canRestore } = await api.docHistory(item, rel);
  const name = rel.split('/').pop()!;
  if (versions.length === 0) return void toast(`No earlier versions of ${name} yet.`);
  let sel = versions[Math.min(1, versions.length - 1)].id;
  let view: 'diff' | 'text' = 'diff';
  let load = 0;
  const list = h('ul.hist-list', { role: 'listbox', 'aria-label': 'Versions' });
  const head = h('strong');
  const body = h('div.hist-body');
  const toggle = h('button.link.small', { onclick: () => ((view = view === 'diff' ? 'text' : 'diff'), void draw()) });
  const restore = h('button.primary', {
    text: 'Restore this version',
    onclick: async () => {
      if (!(await api.restoreDoc(item, rel, sel))) return void toast(`Could not restore ${name}.`);
      close();
      toast(`${name} restored. What was there before is in its history.`);
    },
  }) as HTMLButtonElement;
  const draw = async () => {
    const n = ++load;
    list.replaceChildren(
      ...versions.map((v, i) =>
        h('li', { class: v.id === sel ? 'sel' : '', role: 'option', 'aria-selected': String(v.id === sel), tabindex: 0, 'data-id': v.id, onclick: () => ((sel = v.id), void draw()), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && ((sel = v.id), void draw()) }, h('span', { text: when(v.at) }), i === 0 ? h('span.muted', { text: 'latest' }) : null),
      ),
    );
    const d = await api.docVersion(item, rel, sel);
    if (n !== load || !d) return;
    toggle.textContent = view === 'diff' ? 'Show the whole text' : 'Show what changed';
    toggle.classList.toggle('hidden', d.gone || d.same);
    head.textContent = d.gone ? `${name} is gone. This was in it.` : d.same ? 'This is what is there now' : 'What changed since then';
    if (view === 'diff' && !d.gone && !d.same) body.replaceChildren(diffBox(d.rows, 400));
    else {
      const t = h('div.markdown');
      t.innerHTML = sanitize(d.html);
      body.replaceChildren(t);
    }
    restore.disabled = d.same;
  };
  const close = modal(
    `History of ${name}`,
    h(
      'div.hist',
      {},
      list,
      h('div.hist-main', {}, h('div.row', {}, head, h('span.spacer'), toggle), body, h('div.actions', {}, h('span.muted.small', { text: canRestore ? 'Kept on this PC only.' : 'Kept on this PC only. Marrow never writes to spec-kit folders, so this one can’t be restored here.' }), h('span.spacer'), canRestore ? restore : null)),
    ),
    { wide: true },
  );
  await draw();
}
