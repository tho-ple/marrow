import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { api, h } from './dom';

interface Term {
  term: Terminal;
  fit: FitAddon;
  el: HTMLElement;
  ro: ResizeObserver;
}

const terms = new Map<string, Term>();
const early = new Map<string, string[]>();

const theme = { background: '#15171a', foreground: '#e3e6ea', cursor: '#e3e6ea', selectionBackground: '#264f78' };

export function createTerm(tab: string, host: HTMLElement): HTMLElement {
  const el = h('div.term', { 'data-tab': tab });
  host.append(el);
  const term = new Terminal({
    fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, monospace",
    fontSize: 13,
    cursorBlink: true,
    allowProposedApi: true,
    scrollback: 10000,
    theme,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  term.onData((d) => api.write(tab, d));
  term.onResize(({ cols, rows }) => api.resize(tab, cols, rows));

  // Copy/paste like Windows Terminal: Ctrl+C copies a selection (else it's ^C), Ctrl+V pastes,
  // right-click copies a selection or pastes.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    const k = e.key.toLowerCase();
    if (e.ctrlKey && !e.altKey && k === 'c' && term.hasSelection()) {
      void api.clipboardWrite(term.getSelection());
      term.clearSelection();
      return false;
    }
    if (e.ctrlKey && !e.altKey && (k === 'v' || (e.shiftKey && k === 'v'))) {
      void api.clipboardRead().then((t) => t && term.paste(t));
      return false;
    }
    if (e.ctrlKey && e.shiftKey && k === 'c') {
      if (term.hasSelection()) void api.clipboardWrite(term.getSelection());
      return false;
    }
    return true;
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (term.hasSelection()) {
      void api.clipboardWrite(term.getSelection());
      term.clearSelection();
    } else void api.clipboardRead().then((t) => t && term.paste(t));
  });

  const ro = new ResizeObserver(() => {
    if (el.offsetParent !== null) safeFit(fit);
  });
  ro.observe(el);
  terms.set(tab, { term, fit, el, ro });
  for (const d of early.get(tab) ?? []) term.write(d);
  early.delete(tab);
  return el;
}

function safeFit(fit: FitAddon): void {
  try {
    fit.fit();
  } catch {
    /* not visible */
  }
}

export function writeTerm(tab: string, data: string): void {
  const t = terms.get(tab);
  if (t) t.term.write(data);
  else early.set(tab, [...(early.get(tab) ?? []), data]);
}

export function showTerm(tab: string): void {
  for (const [id, t] of terms) t.el.classList.toggle('hidden', id !== tab);
  const t = terms.get(tab);
  if (t) {
    requestAnimationFrame(() => {
      safeFit(t.fit);
      t.term.focus();
    });
  }
}

export function refitAll(): void {
  for (const t of terms.values()) if (t.el.offsetParent !== null) safeFit(t.fit);
}

export function termExited(tab: string, code: number): void {
  terms.get(tab)?.term.write(`\r\n\x1b[90m[process ended with code ${code}]\x1b[0m\r\n`);
}

export function disposeTerm(tab: string): void {
  const t = terms.get(tab);
  if (!t) return;
  t.ro.disconnect();
  t.term.dispose();
  t.el.remove();
  terms.delete(tab);
}

/** For tests and debugging: the visible text of a terminal. */
export function termText(tab: string): string {
  const t = terms.get(tab);
  if (!t) return '';
  const buf = t.term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '');
  return lines.join('\n');
}

export function termSize(tab: string): { cols: number; rows: number } | null {
  const t = terms.get(tab);
  return t ? { cols: t.term.cols, rows: t.term.rows } : null;
}
