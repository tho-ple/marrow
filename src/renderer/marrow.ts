import type { MarrowChange, MarrowView } from '../shared/api';
import { $, api, h, relTime } from './dom';
import { confirmBox, modal, toast } from './ui';

/** COCKPIT-12: a marrow changes itself. The line beside the logo, "This marrow", and the swap. */

let view: MarrowView | null = null;
let chipTimer: number | undefined;

const LINE: Record<MarrowView['status'], string> = {
  idle: '',
  checking: 'Checking a change…',
  failed: 'A change is not in',
  restart: 'Restart to finish',
  changed: 'Changed just now',
};

export function setMarrow(v: MarrowView | null): void {
  view = v;
  const brand = $<HTMLButtonElement>('brand');
  brand.disabled = !v;
  brand.title = v ? `This marrow: ${v.name}` : '';
  const chip = $('marrow-line');
  clearTimeout(chipTimer);
  const text = v ? (v.asBorn ? 'As born' : LINE[v.status]) : '';
  chip.textContent = text;
  chip.title = v?.note ?? '';
  chip.dataset.status = v?.status ?? 'idle';
  chip.classList.toggle('hidden', !text);
  if (v && v.name && document.title !== `Marrow · ${v.name}`) document.title = `Marrow · ${v.name}`;
  if (v?.status === 'changed') chipTimer = window.setTimeout(() => chip.classList.add('hidden'), 30_000);
}

async function restart(): Promise<void> {
  const question = await api.marrowRestart(false);
  if (question && (await confirmBox('Restart Marrow?', question, 'Restart'))) await api.marrowRestart(true);
}

function changeRow(c: MarrowChange, close: () => void): HTMLElement {
  const body = h('pre.mw-diff');
  const row = h(
    'details.mw-change',
    {
      ontoggle: () => {
        if (!body.textContent) void api.marrowDiff(c.hash).then((d) => (body.textContent = d || 'Nothing to show.'));
      },
    },
    h(
      'summary',
      {},
      h('span.mw-text', { text: c.text }),
      h('span.muted.small', { text: relTime(c.at) }),
      h('button.mini', {
        text: 'Undo',
        title: 'Take back this change only, as a new change',
        onclick: async (e: MouseEvent) => {
          e.preventDefault();
          const r = await api.marrowUndo(c.hash);
          // The dialog would hold up the swap.
          if (r.ok) close();
          else toast(r.error ?? 'Could not undo it.');
        },
      }),
    ),
    body,
  );
  return row;
}

async function thisMarrow(): Promise<void> {
  if (!view) return;
  const v = view;
  const list = await api.marrowChanges();
  const rows = h('div.mw-list');
  const body = h(
    'div.mw',
    {},
    h('p.muted', { text: `${v.name}${v.born ? ` · born ${new Date(v.born).toLocaleDateString()}` : ''} · ${list.length} change${list.length === 1 ? '' : 's'} since` }),
    v.note ? h('p.mw-note', { text: v.note }) : null,
    v.status === 'restart' ? h('p', {}, h('button.primary', { text: 'Restart to finish', onclick: () => (close(), void restart()) })) : null,
    rows,
    h('div.actions', {}, h('button.mini', { text: 'Open source folder', title: v.source, onclick: () => void api.openSource() })),
  );
  const close = modal('This marrow', body);
  rows.append(...(list.length ? list.map((c) => changeRow(c, close)) : [h('p.muted', { text: 'Nothing changed yet. Edit its source in any Claude session, and the change shows up here.' })]));
}

// ---------- the swap (LIVE-3, LIVE-4) ----------

const QUIET_MS = 2000;
let lastInput = 0;
let asked = false;

/** Something a new page would take from me: a dialog, a half-written comment, text in a field. */
function busy(): boolean {
  if (Date.now() - lastInput < QUIET_MS) return true;
  if ($('modal-root').childElementCount > 0 || document.body.classList.contains('resizing')) return true;
  // Composers and commit messages come back; anything else typed would be gone.
  return [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('textarea, input[type=text], input:not([type])')].some(
    (f) => f.offsetParent !== null && f.value !== f.defaultValue && !f.closest('.xterm') && !f.matches('.composer-input, .commit-msg'),
  );
}

/** A newer window is ready: it comes once I have stopped typing. `save` keeps where I am. */
export function swapWhenQuiet(save: () => unknown): void {
  if (asked) return;
  asked = true;
  const timer = window.setInterval(() => {
    if (busy()) return;
    clearInterval(timer);
    sessionStorage.setItem('marrow.place', JSON.stringify(save()));
    api.swapReady();
  }, 200);
}

/** Where I was before the swap, once. */
export function takePlace<T>(): T | null {
  const text = sessionStorage.getItem('marrow.place');
  sessionStorage.removeItem('marrow.place');
  try {
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}

export function initMarrow(): void {
  for (const ev of ['keydown', 'mousedown', 'wheel'] as const) window.addEventListener(ev, () => (lastInput = Date.now()), { capture: true, passive: true });
  $('brand').addEventListener('click', () => void thisMarrow());
  $('marrow-line').addEventListener('click', () => void (view?.status === 'restart' ? restart() : thisMarrow()));
  void api.marrow().then(setMarrow);
}
