import type { EntryState } from '../core/lanes';
import { inInput, nextWatch, shouldFire, type Reminder, type ReminderWhen, type Watch } from '../core/lanes';
import { h } from './dom';
import { toast } from './ui';

/**
 * IDE-6: a bell per spec or session. I say when I want to hear about it (it needs my input,
 * it has waited 10 minutes, at a time) and get one desktop notification, then the bell is off.
 */
const KEY = 'marrow.reminders';
let reminders: Record<string, Reminder> = load();
const watches = new Map<string, Watch>();
let last: Target[] = [];
let redraw: () => void = () => {};

export interface Target {
  id: string;
  label: string;
  state: EntryState;
  open: () => void;
}

function load(): Record<string, Reminder> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Reminder>;
  } catch {
    return {};
  }
}
const save = () => localStorage.setItem(KEY, JSON.stringify(reminders));

const WORD: Record<ReminderWhen, (r: Reminder) => string> = { input: () => 'needs input', idle10: () => 'waited 10m', time: (r) => r.at ?? '' };

export function initReminders(onChange: () => void): void {
  redraw = onChange;
  setInterval(() => evaluate(last), 30_000);
}

/** Checks every target against its reminder; call with the explorer's entries on every update. */
export function evaluate(targets: Target[]): void {
  last = targets;
  const now = Date.now();
  for (const t of targets) {
    const prev = watches.get(t.id);
    const w = nextWatch(prev, t.state, now);
    watches.set(t.id, w);
    const r = reminders[t.id];
    if (r && shouldFire(r, prev, w, now)) fire(t, r);
  }
}

function fire(t: Target, r: Reminder): void {
  delete reminders[t.id];
  save();
  redraw();
  const what = r.when === 'time' ? `It's ${r.at}.` : r.when === 'idle10' ? 'It has waited 10 minutes.' : t.state === 'asks' ? 'It asks you something.' : 'It stopped and waits for you.';
  toast(`🔔 ${t.label}: ${what}`, [{ label: 'Open', primary: true, run: t.open }, { label: 'Later', run: () => {} }], 0);
  try {
    const n = new Notification(`Marrow · ${t.label}`, { body: what, silent: false });
    n.onclick = () => {
      window.focus();
      t.open();
    };
  } catch {
    /* notifications off */
  }
}

const BELL = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M4 11V7a4 4 0 0 1 8 0v4l1.5 1.5h-11L4 11Z"/><path d="M6.5 14a1.5 1.5 0 0 0 3 0"/></svg>';

/** The bell button for a row; shows the reminder when one is set. */
export function bell(t: Omit<Target, 'open'>): HTMLElement {
  const r = reminders[t.id];
  const b = h('button.bell', { class: r ? 'on' : '', title: r ? `Reminder: ${WORD[r.when](r)} (click to change)` : 'Remind me…', 'data-bell': t.id });
  b.innerHTML = BELL;
  if (r) b.append(h('span', { text: WORD[r.when](r) }));
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    pop(b, t);
  });
  return b;
}

export const hasReminder = (id: string) => !!reminders[id];

function pop(anchor: HTMLElement, t: Omit<Target, 'open'>): void {
  document.querySelector('.bell-pop')?.remove();
  const cur = reminders[t.id];
  const next = new Date(Date.now() + 60 * 60_000);
  const time = h('input.bell-time', { type: 'time', value: cur?.at ?? `${String(next.getHours()).padStart(2, '0')}:00` }) as HTMLInputElement;
  const set = (when: ReminderWhen | null) => {
    if (when) reminders[t.id] = { when, at: when === 'time' ? time.value : undefined, setAt: Date.now() };
    else delete reminders[t.id];
    save();
    box.remove();
    redraw();
    if (!when) return;
    if (when === 'input' && inInput(t.state)) toast(`${t.label} already waits for you. The bell rings the next time it gets back to you.`);
    else toast(`Reminder set: ${t.label}, ${WORD[when](reminders[t.id])}.`);
  };
  const opt = (when: ReminderWhen, text: string, extra: HTMLElement | string) =>
    h('button', { class: cur?.when === when ? 'on' : '', 'data-when': when, onclick: () => set(when) }, h('span', { text }), typeof extra === 'string' ? h('span.muted', { text: extra }) : extra);
  time.addEventListener('click', (e) => e.stopPropagation());
  time.addEventListener('keydown', (e) => e.key === 'Enter' && set('time'));
  const box = h(
    'div.bell-pop',
    { role: 'menu' },
    h('div.bell-head', { text: `Remind me · ${t.label}` }),
    opt('input', 'When it needs my input', 'once'),
    opt('idle10', 'When it has waited 10 min', 'once'),
    opt('time', 'At', time),
    h('hr'),
    h('button', { 'data-when': '', onclick: () => set(null) }, h('span', { text: 'No reminder' })),
    h('div.bell-note', { text: 'A desktop notification, also while Marrow is in the tray.' }),
  );
  document.body.append(box);
  const r = anchor.getBoundingClientRect();
  box.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 270))}px`;
  box.style.top = `${Math.min(r.bottom + 4, window.innerHeight - 220)}px`;
  const away = (e: MouseEvent) => {
    if (!box.contains(e.target as Node)) {
      box.remove();
      document.removeEventListener('mousedown', away, true);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', away, true));
}
