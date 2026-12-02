import { $, api, h } from './dom';
import { refitAll } from './terminals';
import { confirmBox, toast } from './ui';

/** The window's own business: errors, zoom, and the question before Exit. */

// ---------- errors ----------

let shownError: (() => void) | null = null;

/** One calm note at a time; what came before it is in the log. */
export function errorToast(text: string, note = false): void {
  // Whoever failed may have said so already.
  const said = [...$('toasts').querySelectorAll('.toast')].some((t) => t.textContent?.includes(text));
  if (said) return;
  shownError?.();
  shownError = toast(h('span', { text: note ? text : `Something went wrong: ${text}` }), [{ label: 'Show log', run: () => api.showErrorLog() }], 15000);
  $('toasts').lastElementChild?.classList.add('err');
}

function report(where: string, e: unknown): void {
  const err = e as { message?: unknown; stack?: unknown } | null;
  const message = typeof err?.message === 'string' ? err.message : typeof e === 'string' ? e : `Thrown ${typeof e}`;
  // Main logged it where it happened; a failed call only arrives here a second time.
  if (message.startsWith('Error invoking remote method')) return;
  // Chromium's note that an observer runs again in the next frame, not an error.
  if (message.startsWith('ResizeObserver loop')) return;
  api.reportError(where, message, typeof err?.stack === 'string' ? err.stack : '');
}

// ---------- zoom ----------

let chip: HTMLElement | null = null;
let chipTimer: number | undefined;

export function zoomed(factor: number): void {
  chip?.remove();
  clearTimeout(chipTimer);
  chip = h('div.zoom-chip', { text: `${Math.round(factor * 100)}%` });
  document.body.append(chip);
  chipTimer = window.setTimeout(() => chip?.remove(), 1200);
  requestAnimationFrame(refitAll);
}

// ---------- Exit ----------

let asking = false;

export async function confirmExit(text: string): Promise<void> {
  // On screen: main need not worry that nobody answers.
  api.exitAsked();
  if (asking) return;
  asking = true;
  const ok = await confirmBox('Exit Marrow?', text, 'End all and exit');
  asking = false;
  api.exitAnswer(ok);
}

export function initShell(): void {
  window.addEventListener('error', (e) => report('window', e.error ?? e.message));
  window.addEventListener('unhandledrejection', (e) => report('window', e.reason));
  // Ctrl+wheel anywhere, also over a terminal. A touchpad pinch comes as many small steps.
  let sum = 0;
  window.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      sum += e.deltaY;
      if (Math.abs(sum) < 50) return;
      api.zoom(sum < 0 ? 1 : -1);
      sum = 0;
    },
    { capture: true, passive: false },
  );
}
