/**
 * NET-1: nothing the app shows may reach another machine, and on Windows a file: URL can: file://host/x
 * (and `//host/x` in a page loaded from file:) is an SMB request that hands the host my NTLM hash.
 * Decided here, used twice: the request guard in main and the sanitizer in the renderer.
 */

const LOCAL_SCHEMES = /^(devtools|data|blob|chrome-error):/i;

/** Percent-decoded until it stops changing, so %255C can't hide a backslash. null: it never stops. */
function decodeAll(s: string): string | null {
  for (let i = 0; i < 6; i++) {
    let next: string;
    try {
      next = decodeURIComponent(s);
    } catch {
      // A stray % is fine in a file name; bytes that aren't UTF-8 still must not hide a slash.
      next = s.replace(/%(2f|5c|3f|2e|25)/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    }
    if (next === s) return s;
    s = next;
  }
  return null;
}

/** Why a request may not be made; null when it stays on this PC. */
export function blockedReason(url: string, windows = true): string | null {
  if (LOCAL_SCHEMES.test(url)) return null;
  if (!/^file:/i.test(url)) return 'not local';
  // Raw, not through URL(): parsers differ in how they fold file:////host into a host.
  const rest = url.slice(5).replace(/[?#].*$/s, '');
  if (!rest.startsWith('///')) return 'file URL with a host';
  const decoded = decodeAll(rest.slice(2));
  if (decoded === null) return 'encoded file path';
  const p = decoded.replace(/\\/g, '/');
  if (p.startsWith('//')) return 'network path';
  // Windows: only a drive letter is a local path (no /??/UNC/…, no /./…).
  if (windows && !/^\/[a-z][:|](\/|$)/i.test(p)) return 'not a drive path';
  return null;
}

/** A src/href that names another machine or a file: not ours to load from a doc or a chat message. */
export function unsafeSource(value: string): boolean {
  // What the URL parser ignores: leading control characters and spaces, tabs and newlines anywhere.
  const v = value.replace(/[\t\r\n]/g, '').replace(/^[\u0000- ]+/, '');
  if (/^file:/i.test(v)) return true;
  const d = decodeAll(v);
  return d === null || [v, d].some((x) => /^[\\/]{2}/.test(x));
}

export const unsafeSrcset = (value: string) => value.split(/[\s,]+/).some((v) => unsafeSource(v));

/** CSS that could load something. Escapes can spell url(), so a backslash counts; url(#id) and url(data:) are fine. */
export function unsafeCss(css: string): boolean {
  const c = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\(\s*["']?\s*(#|data:)/gi, '(');
  return /\\|url\s*\(|image(-set)?\s*\(|src\s*\(|@import|\/\/|file:/i.test(c);
}

const SOURCE_ATTRS = new Set(['src', 'href', 'xlink:href', 'poster', 'background', 'data', 'action', 'formaction', 'cite', 'longdesc', 'lowsrc', 'dynsrc', 'ping', 'codebase', 'manifest', 'profile']);

/** Whether the sanitizer drops this attribute. */
export function unsafeAttr(name: string, value: string): boolean {
  const n = name.toLowerCase();
  if (n === 'style') return unsafeCss(value);
  if (n === 'srcset' || n === 'imagesrcset') return unsafeSrcset(value);
  if (SOURCE_ATTRS.has(n)) return unsafeSource(value);
  // SVG presentation attributes (fill, filter, mask…) take url() too, however it is spelled.
  return /url\s*\(|\\/i.test(value) && /^(fill|stroke|filter|mask|cursor|clip-path|marker(-\w+)?)$/.test(n) && unsafeCss(value);
}
