import { api, h } from './dom';
import { modal, toast } from './ui';

const WORD = { revert: 'put back', delete: 'deleted', 'bring back': 'brought back' } as const;

/** UNDO-1: shows file by file what undoing does, then does exactly that. */
export async function undoDialog(tab: string, id: string): Promise<void> {
  const p = await api.chatUndoPreview(tab, id);
  if (!p) return void toast('There is no snapshot for this turn any more.');
  if (p.files.length === 0) return void toast('The files are already as they were before this prompt.');
  const n = `${p.files.length} file${p.files.length === 1 ? '' : 's'}`;
  const error = h('p.error.hidden');
  const ok = h('button.primary', {
    text: `Put back ${n}`,
    onclick: async () => {
      ok.disabled = true;
      const r = await api.chatUndo(tab, id, p.now);
      if (!r.ok) {
        error.textContent = r.error ?? 'It did not work.';
        error.classList.remove('hidden');
        return;
      }
      close();
      toast(`${n} put back.`, [{ label: 'Take it back', run: () => void undoDialog(tab, r.back!) }, { label: 'OK', run: () => {} }], 20000);
    },
  }) as HTMLButtonElement;
  const close = modal(
    'Put files back',
    h(
      'div.undo',
      {},
      h('p', { text: 'Every change since this prompt goes, also from later prompts and your own edits:' }),
      h('ul.undo-files', {}, ...p.files.map((f) => h('li', {}, h('code', { text: f.path }), h('span.muted', { text: WORD[f.what] })))),
      p.others.length ? h('p.error', { text: `Also at work in this folder: ${p.others.map((o) => `“${o.slice(0, 40)}”`).join(', ')}. Their changes go too.` }) : null,
      h('p.muted.small', { text: 'Commits, ignored files and artifacts in .work stay. The conversation stays too: tell Claude if it should know. You can take this back.' }),
      error,
      h('div.actions', {}, h('span.spacer'), h('button', { text: 'Cancel', onclick: () => close() }), ok),
    ),
  );
  ok.focus();
}
