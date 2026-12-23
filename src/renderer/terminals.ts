import { FitAddon } from '@xterm/addon-fit';
import { Terminal, type ITheme } from '@xterm/xterm';
import brandTheme from '../../assets/brand/xterm-theme.json';
import { api, h } from './dom';

interface Term {
  term: Terminal;
  fit: FitAddon;
  el: HTMLElement;
  ro: ResizeObserver;
}

const terms = new Map<string, Term>();
const early = new Map<string, string[]>();
/** Terminals whose old output is being written again: what came in between is part of it. */
const replaying = new Set<string>();

// TERM-1: the brand kit's xterm theme, as it is (D2).
export const theme: ITheme = { ...brandTheme };

// TERM-2: the kit's mono stack (JetBrains Mono, bundled). xterm measures the cell size when it
// opens, so a terminal opened before the font has loaded switches to it once it is there.
const mono = () => getComputedStyle(document.documentElement).getPropertyValue('--marrow-font-mono').trim() || 'monospace';
let fontReady = false;
const fontLoad = document.fonts.load("13px 'JetBrains Mono'").then(() => void (fontReady = true));

export function createTerm(tab: string, host: HTMLElement): HTMLElement {
  const el = h('div.term', { 'data-tab': tab });
  host.append(el);
  const term = new Terminal({
    fontFamily: fontReady ? mono() : 'monospace',
    fontSize: 13,
    lineHeight: 1.45,
    cursorBlink: true,
    allowProposedApi: true,
    scrollback: 10000,
    theme,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  // Replayed output may hold a program's questions to the terminal; they were answered long ago.
  term.onData((d) => void (replaying.has(tab) || api.write(tab, d)));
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
  if (!fontReady) void fontLoad.then(() => {
    term.options.fontFamily = mono();
    if (el.offsetParent !== null) safeFit(fit);
  });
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
  if (waitingFor.has(tab)) return;
  if (t) t.term.write(data);
  else early.set(tab, [...(early.get(tab) ?? []), data]);
}

const waitingFor = new Set<string>();
/** After the window had to reload: the terminal shows again what it showed. */
export async function replayTerm(tab: string): Promise<void> {
  waitingFor.add(tab);
  const text = await api.ptyBacklog(tab).catch(() => '');
  waitingFor.delete(tab);
  const t = terms.get(tab);
  if (!t || !text) return;
  replaying.add(tab);
  t.term.write(text, () => replaying.delete(tab));
}

/** Output that came before the page knew the terminal is in the backlog too: once is enough. */
export const dropEarly = (tab: string): void => void early.delete(tab);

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
  // A row the terminal wrapped continues the line above: one logical line, whatever the width.
  const lines: string[] = [];
  for (let i = 0; i < buf.length; i++) {
    const row = buf.getLine(i);
    // Keep trailing spaces when the next row continues this one: they can be a word gap.
    const text = row?.translateToString(!buf.getLine(i + 1)?.isWrapped) ?? '';
    if (row?.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.join('\n');
}

export function termSize(tab: string): { cols: number; rows: number } | null {
  const t = terms.get(tab);
  return t ? { cols: t.term.cols, rows: t.term.rows } : null;
}

/** For tests: the options a terminal renders with (TERM-1, TERM-2). */
export function termOptions(tab: string): { theme: ITheme; fontFamily: string; fontSize: number; lineHeight: number } | null {
  const t = terms.get(tab);
  if (!t) return null;
  const o = t.term.options;
  return { theme: { ...o.theme }, fontFamily: o.fontFamily ?? '', fontSize: o.fontSize ?? 0, lineHeight: o.lineHeight ?? 0 };
}
