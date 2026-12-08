import type { EditorApp } from '../shared/api';
import { api, h } from './dom';
import { modal, toast } from './ui';

/**
 * "Open with", as in Windows: pick an app and open the file just once, or always with it. The
 * "always" app is the editor setting (Settings changes it too); without one, every open asks.
 */
export async function openCodeFile(item: string, rel: string, line: number | null, ask = false): Promise<void> {
  if (!ask && (await api.settings()).editor) return api.openInEditor(item, rel, line);
  const where = line ? `${rel}:${line}` : rel;
  const chosen = await chooseApp(where);
  if (!chosen) return;
  if (chosen.always) {
    await api.setSettings({ editor: chosen.app.cmd });
    toast(`Code files now open with ${chosen.app.name}. Change it in Settings or with ▾ “Open with…”.`);
  }
  await api.openInEditor(item, rel, line, chosen.app.cmd);
}

/** The dialog: apps to pick from, "Other app…", then Just once / Always. null when closed. */
export function chooseApp(where: string): Promise<{ app: EditorApp; always: boolean } | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: { app: EditorApp; always: boolean } | null) => {
      if (done) return;
      done = true;
      resolve(v);
      close();
    };
    const list = h('div.ow-list', { role: 'listbox', 'aria-label': 'Apps' });
    let apps: EditorApp[] = [];
    let current = '';
    let picked: EditorApp | null = null;
    const once = h('button', { text: 'Just once', disabled: true, onclick: () => picked && finish({ app: picked, always: false }) }) as HTMLButtonElement;
    const always = h('button.primary', { text: 'Always', disabled: true, onclick: () => picked && finish({ app: picked, always: true }) }) as HTMLButtonElement;
    const render = () => {
      list.replaceChildren(
        ...apps.map((a) =>
          h(
            'div.ow-app',
            {
              role: 'option',
              tabindex: 0,
              onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && (picked?.cmd === a.cmd ? finish({ app: a, always: false }) : ((picked = a), (once.disabled = always.disabled = false), render(), list.querySelector<HTMLElement>(`[data-cmd="${CSS.escape(a.cmd)}"]`)?.focus())),
              'aria-selected': String(picked?.cmd === a.cmd),
              class: picked?.cmd === a.cmd ? 'picked' : '',
              title: a.cmd === 'system' ? 'The app Windows opens this file type with' : a.cmd,
              'data-cmd': a.cmd,
              onclick: () => ((picked = a), (once.disabled = always.disabled = false), render()),
              ondblclick: () => finish({ app: a, always: false }),
            },
            h('span.ow-name', { text: a.name }),
            a.cmd === current ? h('span.tag', { text: 'default' }) : null,
          ),
        ),
        h('div.ow-app.ow-other', {
          role: 'button',
          tabindex: 0,
          onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && (e.target as HTMLElement).click(),
          text: 'Other app on this PC…',
          onclick: async () => {
            const a = await api.pickEditor();
            if (!a) return;
            if (!apps.some((x) => x.cmd === a.cmd)) apps.splice(apps.length - 1, 0, a);
            picked = a;
            once.disabled = always.disabled = false;
            render();
          },
        }),
      );
    };
    const body = h(
      'div.form.open-with',
      {},
      h('div.pop-where', { text: where }),
      list,
      h('p.muted.small', { text: 'Always: code files open with it from now on, without asking. You can change it in Settings.' }),
      h('div.actions', {}, h('span.spacer'), once, always),
    );
    const close = modal('How do you want to open this file?', body, { onClose: () => finish(null) });
    void Promise.all([api.editorApps(), api.settings()]).then(([a, s]) => {
      apps = a;
      current = s.editor;
      picked = apps.find((x) => x.cmd === current) ?? null;
      once.disabled = always.disabled = !picked;
      render();
      (list.querySelector<HTMLElement>('.ow-app.picked') ?? list.querySelector<HTMLElement>('.ow-app'))?.focus();
    });
  });
}
