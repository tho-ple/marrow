export type LinkTarget =
  | { kind: 'anchor'; id: string }
  | { kind: 'external'; url: string }
  | { kind: 'doc'; rel: string; anchor: string | null }
  | { kind: 'file'; rel: string }
  | { kind: 'none' };

const NONE: LinkTarget = { kind: 'none' };

function decode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

/** Joins a relative path onto a folder (both relative to the opened folder). Null if it leaves it. */
export function joinRel(baseDir: string, p: string): string | null {
  const parts = p.startsWith('/') ? [] : baseDir.split('/').filter(Boolean);
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.length > 0 ? parts.join('/') : null;
}

/** Decides what a link in the doc at `currentRel` points to. */
export function resolveLink(currentRel: string, href: string): LinkTarget {
  const h = href.trim();
  if (!h) return NONE;
  if (h.startsWith('#')) {
    const id = decode(h.slice(1));
    return id ? { kind: 'anchor', id } : NONE;
  }
  if (/^(https?:|mailto:)/i.test(h)) return { kind: 'external', url: h };
  if (/^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('//')) return NONE;

  const hash = h.indexOf('#');
  const pathPart = decode(hash === -1 ? h : h.slice(0, hash));
  const anchor = hash === -1 ? null : decode(h.slice(hash + 1)) || null;
  if (pathPart === null) return NONE;

  const dir = currentRel.includes('/') ? currentRel.slice(0, currentRel.lastIndexOf('/')) : '';
  const rel = joinRel(dir, pathPart.replace(/\\/g, '/'));
  if (rel === null) return NONE;
  return /\.md$/i.test(rel) ? { kind: 'doc', rel, anchor } : { kind: 'file', rel };
}
