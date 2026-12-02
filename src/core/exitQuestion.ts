/** What tray Exit asks while something runs. Pure. */

export interface Running {
  kind: 'claude' | 'shell';
  name: string;
  status: 'working' | 'needs-input' | 'ready';
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const short = (s: string) => {
  const line = s.split('\n')[0].trim();
  return `“${line.length > 40 ? `${line.slice(0, 39)}…` : line}”`;
};
const names = (list: Running[]) => {
  const first = list.slice(0, 3).map((r) => short(r.name));
  const more = list.length - first.length;
  if (more > 0) return `${first.join(', ')} and ${more} more`;
  return first.length > 1 ? `${first.slice(0, -1).join(', ')} and ${first[first.length - 1]}` : first[0];
};

/** Null: nothing runs, so there is nothing to ask. */
export function exitQuestion(list: Running[]): string | null {
  if (list.length === 0) return null;
  const claude = list.filter((r) => r.kind === 'claude');
  const shells = list.length - claude.length;
  const what = [claude.length ? plural(claude.length, 'Claude session') : '', shells ? plural(shells, 'shell') : ''].filter(Boolean).join(' and ');
  const working = claude.filter((r) => r.status === 'working');
  const asking = claude.filter((r) => r.status === 'needs-input');
  const out = [`${what} ${list.length === 1 ? 'runs' : 'run'} in Marrow; exiting ends ${list.length === 1 ? 'it' : 'them all'}.`];
  if (working.length) out.push(`Working now: ${names(working)}.`);
  if (asking.length) out.push(`${asking.length === 1 ? 'Asks' : 'Ask'} you something: ${names(asking)}.`);
  if (claude.length) out.push('Claude sessions can be resumed later with Open.');
  return out.join(' ');
}
