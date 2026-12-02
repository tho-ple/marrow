/** The window's size, place and zoom between runs (kept in <data>/window.json). Pure. */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  bounds: Rect | null;
  maximized: boolean;
  zoom: number;
}

export const DEFAULT_SIZE = { width: 1500, height: 950 };
const MIN = { width: 480, height: 320 };
/** Height of the top bar: the part I need to reach to move the window. */
export const BAR = 40;
/** How much of the bar must be on a display. */
const GRIP = 120;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Reads what was saved; anything odd falls back to the defaults. */
export function parseWindowState(text: string | null | undefined): WindowState {
  const out: WindowState = { bounds: null, maximized: false, zoom: 1 };
  let o: any;
  try {
    o = JSON.parse(text ?? '');
  } catch {
    return out;
  }
  if (!o || typeof o !== 'object') return out;
  const b = o.bounds;
  if (b && num(b.x) && num(b.y) && num(b.width) && num(b.height) && b.width > 0 && b.height > 0) out.bounds = { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
  out.maximized = o.maximized === true;
  out.zoom = clampZoom(o.zoom);
  return out;
}

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/**
 * Where the window opens: the saved place when its top bar can be grabbed on a display that is
 * there now, else the same size centred on the primary one. Never larger than its display.
 * `areas` are the displays' work areas, the primary first. Null: nothing saved, Electron decides.
 */
export function visibleBounds(saved: Rect | null, areas: Rect[]): Rect | null {
  if (!saved || areas.length === 0) return null;
  const want = { width: Math.max(MIN.width, saved.width), height: Math.max(MIN.height, saved.height) };
  // The display that shows most of the top bar.
  const shown = (a: Rect) => {
    const w = overlap(saved.x, saved.x + want.width, a.x, a.x + a.width);
    const h = overlap(saved.y, saved.y + BAR, a.y, a.y + a.height);
    return w >= GRIP && h >= BAR / 2 ? w * h : 0;
  };
  const best = areas.reduce((m, a) => (shown(a) > shown(m) ? a : m), areas[0]);
  const on = shown(best) > 0 ? best : null;
  const area = on ?? areas[0];
  const size = { width: Math.min(want.width, area.width), height: Math.min(want.height, area.height) };
  if (!on) return { x: area.x + Math.round((area.width - size.width) / 2), y: area.y + Math.round((area.height - size.height) / 2), ...size };
  // Half off a side is where I put it; the bar itself is never above the display.
  return { x: size.width === area.width ? area.x : saved.x, y: size.height === area.height ? area.y : Math.max(area.y, saved.y), ...size };
}

// ---------- zoom ----------

const STEPS = [0.6, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

export function clampZoom(z: unknown): number {
  return num(z) ? Math.min(Math.max(z, STEPS[0]), STEPS[STEPS.length - 1]) : 1;
}

/** One step in (1) or out (-1); 0 is back to 100%. */
export function nextZoom(now: number, dir: number): number {
  if (dir === 0) return 1;
  if (dir > 0) return STEPS.find((s) => s > now + 0.005) ?? STEPS[STEPS.length - 1];
  return [...STEPS].reverse().find((s) => s < now - 0.005) ?? STEPS[0];
}

/** What a key press means for the zoom; null: nothing. AltGr (Ctrl+Alt) types characters, so it never zooms. */
export function zoomKey(k: { key: string; control: boolean; alt: boolean; shift: boolean; meta?: boolean }): number | null {
  if (!k.control || k.alt || k.meta) return null;
  if (k.key === '+' || (k.key === '=' && !k.shift)) return 1;
  if (k.key === '-' && !k.shift) return -1;
  if (k.key === '0' && !k.shift) return 0;
  return null;
}
