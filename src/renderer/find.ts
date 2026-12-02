import { findMatches, type Piece } from '../core/findText';
import { $, h } from './dom';
import { icon } from './icons';
import { state } from './state';

/**
 * Ctrl+F: find in the artifact (or changes) or in the chat, whichever I last worked in. Matches
 * are painted with the CSS Custom Highlight API, so the page's DOM stays as it is; folded parts
 * are searched too and open when I go to a match in them. Terminals keep Ctrl+F for their program.
 */

type Area = 'pane' | 'chat';

/** Elements that don't end a run of text: a match may cross them. Everything else is a block. */
const INLINE = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'CITE', 'CODE', 'DEL', 'DFN', 'EM', 'FONT', 'I', 'INS', 'KBD', 'LABEL', 'MARK', 'Q', 'S', 'SAMP', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TIME', 'U', 'VAR', 'WBR']);
/** Not text I read there: controls, line numbers, the composer. */
const SKIP = 'style, script, textarea, select, svg, .hidden, .cmt, .ln, .composer, .composer *, .working, .dchev';
const WAIT_MS = 150;

const center = () => $('center');
let last: Area = 'pane';
let open: { area: Area; back: HTMLElement | null } | null = null;
let ranges: Range[] = [];
let more = false;
let cur = -1;
/** The current match was gone to (not only counted while typing). */
let visited = false;

// ---------- where to search ----------

function rootOf(area: Area): HTMLElement | null {
  const c = center();
  if (area === 'pane') return c.classList.contains('mode-item') && !c.classList.contains('no-review') ? document.querySelector<HTMLElement>('.pane-content') : null;
  if (c.classList.contains('mode-empty') || (c.classList.contains('tool-min') && !c.classList.contains('mode-loose')) || !state.view) return null;
  return document.querySelector<HTMLElement>(`.term.chat[data-tab="${state.view}"]`);
}
const scrollerOf = (area: Area) => (area === 'pane' ? document.querySelector<HTMLElement>('.pane-scroll') : (rootOf('chat')?.querySelector<HTMLElement>('.chat-scroll') ?? null));

function areaAt(t: EventTarget | null): Area | null {
  const el = t instanceof Element ? t : null;
  if (el?.closest('#pane-host, #doctabs')) return 'pane';
  return el?.closest('#terms, #toolhead') ? 'chat' : null;
}

function pickArea(): Area | null {
  const want = areaAt(document.activeElement) ?? last;
  if (rootOf(want)) return want;
  const other: Area = want === 'pane' ? 'chat' : 'pane';
  return rootOf(other) ? other : null;
}

// ---------- the bar ----------

const input = h('input.find-q', { type: 'text', placeholder: 'Find', spellcheck: false, 'aria-label': 'Find' }) as HTMLInputElement;
const count = h('span.find-n', { 'aria-live': 'polite' });
const bar = h(
  'div.find.hidden',
  { role: 'search' },
  h('span.find-ic', {}, icon('search', 13)),
  input,
  count,
  h('button.icon-btn.find-prev', { title: 'Previous (Shift+Enter)', 'aria-label': 'Previous match', onclick: () => go(-1) }, icon('chevron', 13)),
  h('button.icon-btn.find-next', { title: 'Next (Enter)', 'aria-label': 'Next match', onclick: () => go(1) }, icon('chevron', 13)),
  h('button.icon-btn', { title: 'Close (Esc)', 'aria-label': 'Close find', onclick: () => close() }, icon('x', 13)),
);

function show(): void {
  const area = pickArea();
  if (!area) return;
  const sel = window.getSelection()?.toString().trim() ?? '';
  const active = document.activeElement instanceof HTMLElement && !bar.contains(document.activeElement) ? document.activeElement : null;
  open = { area, back: active ?? open?.back ?? null };
  bar.dataset.area = area;
  bar.classList.remove('hidden');
  if (sel && sel.length <= 100 && !sel.includes('\n') && areaAt(window.getSelection()!.anchorNode?.parentElement ?? null) === area) input.value = sel;
  watch();
  input.focus();
  input.select();
  search(true);
}

function close(): void {
  if (!open) return;
  const back = open.back;
  const area = open.area;
  open = null;
  observer.disconnect();
  bar.classList.add('hidden');
  paint([], -1);
  ranges = [];
  if (back?.isConnected && back !== document.body && back.offsetParent !== null) back.focus();
  else if (area === 'pane') document.querySelector<HTMLElement>('.pane')?.focus();
  else rootOf('chat')?.querySelector<HTMLElement>('.composer-input')?.focus();
}

// ---------- searching ----------

function textsOf(root: HTMLElement): { nodes: Text[]; pieces: Piece[] } {
  const nodes: Text[] = [];
  const pieces: Piece[] = [];
  let block = true;
  const walk = (el: Element) => {
    for (const n of el.childNodes) {
      if (n instanceof Text) {
        if (!n.data) continue;
        nodes.push(n);
        pieces.push({ text: n.data, breakBefore: block });
        block = false;
      } else if (n instanceof Element) {
        if (n.matches(SKIP)) continue;
        const inline = INLINE.has(n.tagName);
        if (!inline) block = true;
        walk(n);
        if (!inline) block = true;
      }
    }
  };
  walk(root);
  return { nodes, pieces };
}

/** `from`: start at the first match in view; else the content changed and the place is kept. */
function search(from: boolean): void {
  if (!open) return;
  const root = rootOf(open.area);
  if (!root) return close();
  const { nodes, pieces } = textsOf(root);
  const found = findMatches(pieces, input.value);
  more = found.more;
  ranges = found.matches.map((m) => {
    const r = document.createRange();
    r.setStart(nodes[m.start[0]], m.start[1]);
    r.setEnd(nodes[m.end[0]], m.end[1]);
    return r;
  });
  if (from) {
    visited = false;
    cur = firstInView();
    // Typing only moves to a match I can see; folded parts open when I go there.
    if (cur >= 0 && !folded(ranges[cur])) reveal();
  } else cur = Math.min(cur, ranges.length - 1);
  if (cur < 0 && ranges.length) cur = 0;
  paint(ranges, cur);
  label();
}

/** Inside a closed <details> or tool call (which still has a layout box, so it is not asked for one). */
function folded(r: Range): boolean {
  for (let p = r.startContainer.parentElement; p && p !== center(); p = p.parentElement) {
    const d = p.parentElement;
    if (d instanceof HTMLDetailsElement && !d.open && p.tagName !== 'SUMMARY') return true;
    if (p.classList.contains('tool-detail') && !d?.classList.contains('open')) return true;
  }
  return false;
}

function firstInView(): number {
  const top = scrollerOf(open!.area)?.getBoundingClientRect().top ?? 0;
  const i = ranges.findIndex((r) => {
    const b = r.getClientRects()[0];
    return !!b && b.bottom >= top && !folded(r);
  });
  return i >= 0 ? i : ranges.length ? 0 : -1;
}

function label(): void {
  const none = input.value.trim() !== '' && ranges.length === 0;
  bar.classList.toggle('none', none);
  count.textContent = none ? 'No matches' : ranges.length ? `${cur + 1} of ${ranges.length}${more ? '+' : ''}` : '';
}

function paint(all: Range[], at: number): void {
  if (!all.length) {
    CSS.highlights.delete('find');
    CSS.highlights.delete('find-current');
    return;
  }
  CSS.highlights.set('find', new Highlight(...all.filter((_, i) => i !== at)));
  const now = new Highlight(...(at >= 0 ? [all[at]] : []));
  now.priority = 1;
  CSS.highlights.set('find-current', now);
}

function go(dir: 1 | -1): void {
  if (!open || ranges.length === 0) return;
  // The first Enter goes to the match that is counted, when it is still folded away.
  if (visited || !folded(ranges[cur])) cur = (cur + dir + ranges.length) % ranges.length;
  visited = true;
  reveal();
  paint(ranges, cur);
  label();
}

/** Opens what hides the current match and scrolls it into view. */
function reveal(): void {
  const r = ranges[cur];
  if (!r || !open) return;
  const el = r.startContainer.parentElement!;
  for (let p: Element | null = el; p && p !== center(); p = p.parentElement) {
    const d: Element | null = p.parentElement;
    if (d instanceof HTMLDetailsElement && !d.open && p.tagName !== 'SUMMARY') d.open = true;
    if (p.classList.contains('tool-detail')) d?.classList.add('open');
  }
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const s = scrollerOf(open.area);
  const b = r.getBoundingClientRect();
  if (!s || !s.contains(el)) return;
  const v = s.getBoundingClientRect();
  if (b.top < v.top + 44 || b.bottom > v.bottom - 24) s.scrollTop += b.top - v.top - v.height / 2;
}

// ---------- content that changes while the bar is open ----------

let timer: number | undefined;
const observer = new MutationObserver(() => {
  timer ??= window.setTimeout(() => {
    timer = undefined;
    search(false);
  }, WAIT_MS);
});
function watch(): void {
  observer.disconnect();
  for (const id of ['terms', 'pane-host']) observer.observe($(id), { subtree: true, childList: true, characterData: true });
  // Another session or spec, or a panel that went away.
  observer.observe(center(), { attributes: true, attributeFilter: ['class'] });
  observer.observe($('terms'), { subtree: true, attributes: true, attributeFilter: ['class'], childList: true, characterData: true });
}

export function initFind(): void {
  center().append(bar);
  const note = (e: Event) => (last = areaAt(e.target) ?? last);
  for (const ev of ['mousedown', 'focusin', 'wheel']) document.addEventListener(ev, note, { capture: true, passive: true });
  input.addEventListener('input', () => search(true));
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target === input) go(e.shiftKey ? -1 : 1);
    else if (e.key === 'Escape') close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  window.addEventListener('keydown', (e) => {
    // A real terminal keeps its keys, and a dialog is not searched.
    if ((document.activeElement as HTMLElement | null)?.closest('.term:not(.chat)') || $('modal-root').children.length) return;
    if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') show();
    else if (e.key === 'F3' && open) go(e.shiftKey ? -1 : 1);
    else return;
    e.preventDefault();
  });
}
