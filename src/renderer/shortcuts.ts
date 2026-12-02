import { $, h } from './dom';
import { modal } from './ui';

/** Every shortcut there is, by where it works. A new one gets its line here. */
export const SHORTCUTS: ReadonlyArray<{ group: string; keys: ReadonlyArray<readonly [what: string, ...combos: string[]]> }> = [
  {
    group: 'Everywhere',
    keys: [
      ['Search everything', 'Ctrl K'],
      ['Find in what is open', 'Ctrl F'],
      ['New spec', 'Ctrl Shift N'],
      ['New session', 'Ctrl T'],
      ['New shell', 'Ctrl Shift T'],
      ['Close the session', 'Ctrl W'],
      ['Next, previous in Input', 'Ctrl Tab', 'Ctrl Shift Tab'],
      ['Show or hide Marrow, from any app', 'Ctrl Alt K'],
      ['This list', '?', 'F1'],
    ],
  },
  {
    group: 'View',
    keys: [
      ['Sidebar', 'Ctrl B'],
      ['Review panel', 'Ctrl D'],
      ['Sessions', 'Ctrl J'],
      ['Larger, smaller', 'Ctrl +', 'Ctrl -'],
      ['Normal size', 'Ctrl 0'],
      ['Close a dialog', 'Esc'],
    ],
  },
  {
    group: 'Chat',
    keys: [
      ['Send', 'Enter'],
      ['New line', 'Shift Enter'],
      ['Commands and skills', '/'],
      ['Pick a command', '↑ ↓', 'Tab'],
      ['Switch the permission mode', 'Shift Tab'],
      ['Stop Claude', 'Esc'],
    ],
  },
  {
    group: 'When Claude asks, with nothing typed',
    keys: [
      ['Allow (a risky request: press it twice)', 'Ctrl Enter'],
      ['Always allow, when offered', 'Ctrl Shift Enter'],
      ['Deny, or skip a question', 'Ctrl Backspace'],
      ['Pick an option', '1 … 9'],
      ['Answer the question', 'Enter'],
    ],
  },
  {
    group: 'Terminal',
    keys: [
      ['Copy the selection', 'Ctrl C', 'Ctrl Shift C'],
      ['Paste', 'Ctrl V'],
      ['Copy or paste', 'Right click'],
    ],
  },
  {
    group: 'Comments on an artifact',
    keys: [
      ['Add the comment', 'Ctrl Enter'],
      ['Cancel', 'Esc'],
    ],
  },
];

/** The shortcuts as a dialog; a second call while it is open does nothing. */
export function shortcutSheet(): void {
  if ($('modal-root').querySelector('.keys')) return;
  // The dialog takes the focus: keys pressed in it must not reach the composer below.
  const back = document.activeElement as HTMLElement | null;
  modal(
    'Keyboard shortcuts',
    h('div', {}, h('div.keys', { tabindex: -1, autofocus: true }, ...SHORTCUTS.map((g) => h('section', {}, h('h3', { text: g.group }), h('dl', {}, ...g.keys.map(([what, ...combos]) => h('div', {}, h('dt', { text: what }), h('dd', {}, ...combos.map((c) => h('kbd', { text: c })))))))) )),
    { wide: true, onClose: () => back?.focus() },
  );
}

/** F1 anywhere; ? unless I'm typing. Captured, so a terminal doesn't get F1 too. */
export function initShortcuts(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const typing = (document.activeElement as HTMLElement | null)?.closest('input, textarea, select, [contenteditable], .xterm');
      if (!(e.key === 'F1' || (e.key === '?' && !typing && !$('modal-root').childElementCount))) return;
      e.preventDefault();
      e.stopPropagation();
      shortcutSheet();
    },
    true,
  );
}
