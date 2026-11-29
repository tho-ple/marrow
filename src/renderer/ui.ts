import { $, h } from './dom';
import { icon } from './icons';

/** Modal dialog in the page (never a browser dialog). Returns a close function. */
export function modal(title: string, body: HTMLElement, opts: { wide?: boolean; bare?: boolean; onClose?: () => void } = {}): () => void {
  const root = $('modal-root');
  const close = () => {
    wrap.remove();
    document.removeEventListener('keydown', onKey, true);
    opts.onClose?.();
  };
  const onKey = (e: KeyboardEvent) => {
    // A dialog opened from a dialog: Esc closes the top one only.
    if (e.key === 'Escape' && root.lastElementChild === wrap) {
      e.stopPropagation();
      close();
    }
  };
  const wrap = h(
    'div.modal-back',
    {
      // `e.target === wrap && close()` once returned false here, which cancelled every mousedown
      // in the dialog: clicking a field never focused it. h() now ignores return values too.
      onmousedown: (e: MouseEvent) => {
        if (e.target === wrap) close();
      },
    },
    h('div.modal', { class: `${opts.wide ? 'wide' : ''} ${opts.bare ? 'bare' : ''}`, role: 'dialog', 'aria-label': title }, opts.bare ? null : h('header', {}, h('h2', { text: title }), h('button.x', { title: 'Close (Esc)', 'aria-label': 'Close', onclick: close }, icon('x', 16))), body),
  );
  root.append(wrap);
  document.addEventListener('keydown', onKey, true);
  queueMicrotask(() => body.querySelector<HTMLElement>('[autofocus], input, textarea, select, button.primary')?.focus());
  return close;
}

export function confirmBox(title: string, text: string, ok: string): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    const done = (v: boolean) => {
      answered = true;
      close();
      resolve(v);
    };
    const body = h(
      'div.confirm',
      {},
      h('p', { text }),
      h('div.actions', {}, h('button', { onclick: () => done(false) }, 'Cancel'), h('button.primary.danger', { onclick: () => done(true), autofocus: true }, ok)),
    );
    const close = modal(title, body, { onClose: () => !answered && resolve(false) });
  });
}

export function promptBox(title: string, label: string, value = '', ok = 'Save'): Promise<string | null> {
  return new Promise((resolve) => {
    let answered = false;
    const input = h('input', { type: 'text', value, autofocus: true });
    const done = (v: string | null) => {
      answered = true;
      close();
      resolve(v);
    };
    input.addEventListener('keydown', (e) => e.key === 'Enter' && done(input.value));
    const body = h('div.form', {}, h('label', {}, label, input), h('div.actions', {}, h('button', { onclick: () => done(null) }, 'Cancel'), h('button.primary', { onclick: () => done(input.value) }, ok)));
    const close = modal(title, body, { onClose: () => !answered && resolve(null) });
    queueMicrotask(() => input.select());
  });
}

/** Toast with optional actions; returns a function that removes it. */
export function toast(content: string | HTMLElement, actions: Array<{ label: string; primary?: boolean; run: () => void | Promise<void> }> = [], ms = 9000): () => void {
  const box = h('div.toast', {}, typeof content === 'string' ? h('span', { text: content }) : content);
  const remove = () => box.remove();
  if (actions.length) {
    box.append(
      h(
        'div.toast-actions',
        {},
        actions.map((a) =>
          h(`button${a.primary ? '.primary' : ''}` as 'button', {
            text: a.label,
            onclick: async () => {
              remove();
              await a.run();
            },
          }),
        ),
      ),
    );
  }
  box.append(h('button.x', { title: 'Dismiss', onclick: remove }, '×'));
  $('toasts').append(box);
  if (ms > 0) setTimeout(remove, ms);
  return remove;
}
