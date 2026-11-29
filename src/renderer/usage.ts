import { current, elapsed, FIVE_HOURS, WEEK, type LimitWindow } from '../core/limits';
import { compact, type UsageRow } from '../core/usage';
import type { LimitsView, UsageView } from '../shared/api';
import { $, api, h } from './dom';
import { icon } from './icons';
import { modal } from './ui';

let view: LimitsView = { limits: null, statusLine: 'off' };

const level = (pct: number) => (pct >= 90 ? 'crit' : pct >= 75 ? 'warn' : 'ok');

/** "2h 13m", "3d 4h", "12m". */
export function untilText(iso: string | null, nowMs = Date.now()): string {
  if (!iso) return '';
  const min = Math.max(0, Math.round((Date.parse(iso) - nowMs) / 60_000));
  if (min < 60) return `${min}m`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs}h ${min % 60}m`;
  return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
}

function resetAt(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return d.toLocaleString([], sameDay ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

/** One meter: fill = used, tick = how far the window has run (even pace). */
function meter(w: LimitWindow, lengthMs: number, cls = ''): HTMLElement {
  const pace = elapsed(w, lengthMs, Date.now());
  return h(
    'span.meter',
    { class: `${cls} l-${level(w.pct)}` },
    h('span.meter-fill', { style: `width:${w.pct}%` }),
    pace !== null ? h('span.meter-pace', { style: `left:${pace * 100}%` }) : null,
  );
}

// ---------- the panel at the bottom of the explorer (IDE-8) ----------

let open = localStorage.getItem('marrow.usageOpen') === '1';
let summary: UsageView['summary'] | null = null;

/** Two bars (5 h, week) until I open it; open, the reset times, the pace and where it went. */
export function renderUsagePanel(): void {
  const el = $('usage');
  const now = Date.now();
  const five = current(view.limits?.fiveHour ?? null, now);
  const week = current(view.limits?.week ?? null, now);
  const bar = (label: string, w: LimitWindow | null, len: number) =>
    h(
      'div.u-row',
      { title: w ? `${label}: ${Math.round(w.pct)}% used${w.resetsAt ? `, resets ${resetAt(w.resetsAt)} (in ${untilText(w.resetsAt)})` : ''}` : `${label}: not reported` },
      h('span.u-label', { text: label }),
      w ? meter(w, len) : h('span.meter.none'),
      h('span', { class: `u-pct ${w ? `l-${level(w.pct)}` : 'muted'}`, text: w ? `${Math.round(w.pct)}%` : '–' }),
      open && w?.resetsAt ? h('span.u-reset.muted', { text: resetAt(w.resetsAt) }) : null,
    );
  const top = (summary?.byProject ?? []).slice(0, 3);
  const total = summary?.week.tokens ?? 0;
  el.className = `usage-panel${open ? ' open' : ''}`;
  el.replaceChildren(h('div.u-body', {},
    h('div.u-head', {}, h('span.u-title', {}, h('span.tw', { class: open ? 'down' : '' }, icon('chevron', 12)), 'Usage'), open ? h('button.link', { text: 'details…', onclick: (e: MouseEvent) => (e.stopPropagation(), void usageDialog()) }) : null),
    bar('5 h', five, FIVE_HOURS),
    bar('Week', week, WEEK),
    open
      ? h(
          'div.u-more',
          {},
          !five && !week ? h('p.muted.small', { text: sourceNote(view) }) : null,
          top.length
            ? h(
                'div.u-top',
                {},
                h('div.muted.small', { text: 'This week, by folder' }),
                top.map((r) => h('div.u-proj', { title: `${r.tokens.toLocaleString()} tokens` }, h('span.u-name', { text: r.name }), h('span.u-share', { text: total ? `${Math.round((r.tokens / total) * 100)}%` : compact(r.tokens) }))),
              )
            : summary
              ? null
              : h('p.muted.small', { text: 'Reading transcripts…' }),
        )
      : null,
  ));
}

export function setLimits(v: LimitsView): void {
  view = v;
  renderUsagePanel();
}

export async function initUsage(): Promise<void> {
  $('usage').addEventListener('click', async () => {
    open = !open;
    localStorage.setItem('marrow.usageOpen', open ? '1' : '0');
    renderUsagePanel();
    if (open) {
      const u = await api.usage();
      summary = u.summary;
      view = u;
      renderUsagePanel();
    }
  });
  setLimits(await api.limits());
  if (open) void api.usage().then((u) => ((summary = u.summary), (view = u), renderUsagePanel()));
  // Countdowns and passed resets move on even when Claude reports nothing new.
  setInterval(renderUsagePanel, 60_000);
}

// ---------- the dialog ----------

function limitRow(label: string, w: LimitWindow | null, lengthMs: number): HTMLElement {
  const now = Date.now();
  const c = current(w, now);
  if (!c) return h('div.limit-row', {}, h('span.limit-label', { text: label }), h('span.muted', { text: 'not reported' }));
  const pace = elapsed(c, lengthMs, now);
  const diff = pace === null ? 0 : c.pct - pace * 100;
  const paceText = pace === null ? '' : diff > 10 ? 'ahead of an even pace' : diff < -10 ? 'below an even pace' : 'about on pace';
  const lv = level(c.pct);
  return h(
    'div.limit-row',
    {},
    h('span.limit-label', { text: label }),
    meter(c, lengthMs),
    h('span', { class: `pct big l-${lv}`, text: `${Math.round(c.pct)}%` }),
    h(
      'span.limit-meta.muted',
      {},
      lv !== 'ok' ? h('span', { class: `l-${lv}`, text: lv === 'crit' ? '⚠ almost used up · ' : '⚠ getting close · ' }) : null,
      c.resetsAt ? `resets in ${untilText(c.resetsAt)} (${resetAt(c.resetsAt)})` : '',
      paceText ? ` · ${paceText}` : '',
    ),
  );
}

function sourceNote(v: LimitsView): string {
  if (v.limits) return `As Claude last reported them, ${new Date(v.limits.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}. They update while any Claude session runs. The tick on a bar marks an even pace through the window.`;
  if (v.statusLine === 'other') return 'You have your own status line in ~/.claude/settings.json, so Marrow doesn’t get the plan limits. Remove it (or /usage in Claude) to see them.';
  if (v.statusLine === 'unreadable') return '~/.claude/settings.json isn’t valid JSON, so Marrow’s status line wasn’t added.';
  return 'No limits reported yet. They show up after Claude’s next reply (logged in with a Claude plan, not an API key).';
}

function barTable(rows: UsageRow[], max: number, limit = 8): HTMLElement {
  const shown = rows.slice(0, limit);
  const rest = rows.slice(limit);
  if (rest.length) {
    shown.push(rest.reduce((a, r) => ({ ...a, tokens: a.tokens + r.tokens, cacheRead: a.cacheRead + r.cacheRead, output: a.output + r.output, messages: a.messages + r.messages }), { name: `${rest.length} more`, tokens: 0, cacheRead: 0, output: 0, messages: 0 }));
  }
  if (shown.length === 0) return h('p.muted', { text: 'Nothing in the last 7 days.' });
  return h(
    'table.usage-table',
    {},
    h('thead', {}, h('tr', {}, h('th', { text: '' }), h('th', { text: '' }), h('th.num', { text: 'Tokens' }), h('th.num', { text: 'Output' }), h('th.num', { text: 'Msgs' }))),
    h(
      'tbody',
      {},
      shown.map((r) =>
        h(
          'tr',
          { title: `${r.name}\n${r.tokens.toLocaleString()} tokens (${r.output.toLocaleString()} output)\n${r.cacheRead.toLocaleString()} cache reads\n${r.messages} messages` },
          h('td.name', { text: r.name }),
          h('td.barcell', {}, h('span.hbar', { style: `width:${max > 0 ? Math.max((r.tokens / max) * 100, 0.5) : 0}%` })),
          h('td.num', { text: compact(r.tokens) }),
          h('td.num.muted', { text: compact(r.output) }),
          h('td.num.muted', { text: String(r.messages) }),
        ),
      ),
    ),
  );
}

function dayBars(days: UsageRow[]): HTMLElement {
  const max = Math.max(...days.map((d) => d.tokens), 1);
  const today = days.length - 1;
  return h(
    'div.daybars',
    { role: 'img', 'aria-label': `Tokens per day: ${days.map((d) => `${d.name} ${compact(d.tokens)}`).join(', ')}` },
    days.map((d, i) => {
      const date = new Date(`${d.name}T12:00:00`);
      return h(
        'div.daybar',
        { title: `${date.toLocaleDateString([], { weekday: 'long', day: '2-digit', month: '2-digit' })}\n${d.tokens.toLocaleString()} tokens · ${d.messages} messages` },
        h('span.daybar-val', { text: d.tokens ? compact(d.tokens) : '' }),
        h('span.daybar-track', {}, h('span.daybar-fill', { style: `height:${(d.tokens / max) * 100}%` })),
        h('span.daybar-day', { class: i === today ? 'today' : '', text: i === today ? 'today' : date.toLocaleDateString([], { weekday: 'short' }) }),
      );
    }),
  );
}

export async function usageDialog(): Promise<void> {
  const body = h('div.usage', {}, h('p.muted', { text: 'Reading transcripts…' }));
  modal('Claude usage', body, { wide: true });
  const render = async () => {
    const u = await api.usage();
    view = u;
    summary = u.summary;
    renderUsagePanel();
    const s = u.summary;
    body.replaceChildren(
      h('h3', { text: 'Plan limits' }),
      limitRow('Current session (5h)', u.limits?.fiveHour ?? null, FIVE_HOURS),
      limitRow('This week', u.limits?.week ?? null, WEEK),
      h('p.muted.small', { text: sourceNote(u) }),
      h('h3', { text: 'Where it went · last 7 days' }),
      h(
        'div.usage-tiles',
        {},
        h('div.tile', {}, h('span.tile-num', { text: compact(s.today.tokens) }), h('span.muted.small', { text: `tokens today · ${s.today.messages} msgs` })),
        h('div.tile', {}, h('span.tile-num', { text: compact(s.week.tokens) }), h('span.muted.small', { text: `tokens in 7 days · ${s.week.messages} msgs` })),
        h('div.tile', {}, h('span.tile-num', { text: compact(s.week.cacheRead) }), h('span.muted.small', { text: 'cache reads in 7 days' })),
      ),
      dayBars(s.byDay),
      h('div.usage-cols', {}, h('div', {}, h('h4', { text: 'By project' }), barTable(s.byProject, s.byProject[0]?.tokens ?? 0)), h('div', {}, h('h4', { text: 'By model' }), barTable(s.byModel, s.byModel[0]?.tokens ?? 0))),
      h('p.muted.small', { text: 'Tokens = input + cache writes + output, from Claude Code’s transcripts on this PC (sub-agents included). Cache reads are many and cheap, so they’re counted apart. Use on other devices or claude.ai isn’t in here, but it is in the plan limits.' }),
      h('div.actions', {}, h('button', { text: 'Refresh', onclick: () => void render() })),
    );
  };
  await render();
}
