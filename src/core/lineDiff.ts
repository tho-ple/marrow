/** A small line diff for the permission card: what a Write changes in the file that is there. */

export interface DiffRow {
  kind: 'add' | 'del' | 'ctx' | 'gap';
  text: string;
}

const split = (s: string) => (s === '' ? [] : s.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'));

/** Changed lines with `context` unchanged ones around them; the rest becomes a gap row. */
export function lineDiff(before: string, after: string, context = 3): DiffRow[] {
  const a = split(before);
  const b = split(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const ctx = (text: string): DiffRow => ({ kind: 'ctx', text });
  const rows = [...a.slice(0, start).map(ctx), ...middle(a.slice(start, a.length - end), b.slice(start, b.length - end)), ...a.slice(a.length - end).map(ctx)];

  const near = rows.map(() => false);
  rows.forEach((r, i) => {
    if (r.kind !== 'ctx') near.fill(true, Math.max(0, i - context), i + context + 1);
  });
  const out: DiffRow[] = [];
  let hidden = 0;
  const gap = () => {
    if (hidden) out.push({ kind: 'gap', text: `${hidden} unchanged line${hidden === 1 ? '' : 's'}` });
    hidden = 0;
  };
  rows.forEach((r, i) => {
    if (!near[i]) return void hidden++;
    gap();
    out.push(r);
  });
  gap();
  return out;
}

/** Longest common subsequence; a change too big for that is shown as all out, all in. */
function middle(a: string[], b: string[]): DiffRow[] {
  const del = (text: string): DiffRow => ({ kind: 'del', text });
  const add = (text: string): DiffRow => ({ kind: 'add', text });
  if (!a.length || !b.length || a.length * b.length > 2_000_000) return [...a.map(del), ...b.map(add)];
  const w = b.length + 1;
  const len = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) len[i * w + j] = a[i] === b[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
  const out: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: 'ctx', text: a[i] });
      i++;
      j++;
    } else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) out.push(del(a[i++]));
    else out.push(add(b[j++]));
  }
  return [...out, ...a.slice(i).map(del), ...b.slice(j).map(add)];
}
