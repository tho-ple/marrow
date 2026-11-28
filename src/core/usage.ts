/**
 * Token usage from Claude Code's own transcripts (~/.claude/projects/**\/*.jsonl), read locally.
 * Says where the quota went: by project, by model, by day.
 */

export interface UsageEntry {
  /** message id + request id: a message is logged once per content block, count it once. */
  key: string;
  at: number;
  model: string;
  project: string;
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

function baseName(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

/** One transcript line → its usage, or null for anything that isn't a billed assistant message. */
export function parseUsageLine(line: string): UsageEntry | null {
  // Cheap filter first: most lines are tool results and prompts.
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
  let o: any;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  const m = o?.message;
  const u = m?.usage;
  if (o?.type !== 'assistant' || !u || typeof m.model !== 'string' || m.model === '<synthetic>') return null;
  const at = Date.parse(o.timestamp);
  if (Number.isNaN(at)) return null;
  const key = `${m.id ?? ''}:${o.requestId ?? ''}`;
  if (key === ':') return null;
  return {
    key,
    at,
    model: m.model,
    project: typeof o.cwd === 'string' && o.cwd ? baseName(o.cwd) : '(unknown)',
    input: num(u.input_tokens),
    cacheWrite: num(u.cache_creation_input_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    output: num(u.output_tokens),
  };
}

export interface Tally {
  /** Input + cache writes + output. Cache reads are counted apart: there are many and they're cheap. */
  tokens: number;
  cacheRead: number;
  output: number;
  messages: number;
}

export interface UsageRow extends Tally {
  name: string;
}

export interface UsageSummary {
  since: string;
  today: Tally;
  week: Tally;
  byProject: UsageRow[];
  byModel: UsageRow[];
  /** Oldest first, one per local calendar day, `name` = YYYY-MM-DD. */
  byDay: UsageRow[];
}

const empty = (): Tally => ({ tokens: 0, cacheRead: 0, output: 0, messages: 0 });

function add(t: Tally, e: UsageEntry): void {
  t.tokens += e.input + e.cacheWrite + e.output;
  t.cacheRead += e.cacheRead;
  t.output += e.output;
  t.messages += 1;
}

const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** "claude-opus-5-5-20261001" → "opus-5-5". */
export function modelName(id: string): string {
  return id.replace(/^claude-/, '').replace(/-\d{8}$/, '');
}

/** Sums the last `days` local days (today included), counting each message once. */
export function summarize(entries: Iterable<UsageEntry>, nowMs: number, days = 7): UsageSummary {
  const start = new Date(nowMs);
  start.setHours(0, 0, 0, 0);
  const todayStart = start.getTime();
  start.setDate(start.getDate() - (days - 1));
  const since = start.getTime();

  const seen = new Set<string>();
  const today = empty();
  const week = empty();
  const projects = new Map<string, Tally>();
  const models = new Map<string, Tally>();
  const dayMap = new Map<string, Tally>();
  const d = new Date(since);
  for (let i = 0; i < days; i++) {
    dayMap.set(dayKey(d.getTime()), empty());
    d.setDate(d.getDate() + 1);
  }
  const bucket = (m: Map<string, Tally>, k: string) => m.get(k) ?? m.set(k, empty()).get(k)!;

  for (const e of entries) {
    if (e.at < since || e.at > nowMs + 60_000 || seen.has(e.key)) continue;
    seen.add(e.key);
    add(week, e);
    if (e.at >= todayStart) add(today, e);
    add(bucket(projects, e.project), e);
    add(bucket(models, modelName(e.model)), e);
    const day = dayMap.get(dayKey(e.at));
    if (day) add(day, e);
  }
  const rows = (m: Map<string, Tally>) => [...m].map(([name, t]) => ({ name, ...t })).sort((a, b) => b.tokens - a.tokens);
  return {
    since: new Date(since).toISOString(),
    today,
    week,
    byProject: rows(projects),
    byModel: rows(models),
    byDay: [...dayMap].map(([name, t]) => ({ name, ...t })),
  };
}

/** 1234 → "1.2k", 3400000 → "3.4M". */
export function compact(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
  return `${(n / 1e9).toFixed(1)}B`;
}
