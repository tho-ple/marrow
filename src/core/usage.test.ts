import { describe, expect, it } from 'vitest';
import { current, elapsed, FIVE_HOURS, limitsFromStatusInput, statusLineText } from './limits';
import { compact, modelName, parseUsageLine, summarize, type UsageEntry } from './usage';

describe('plan limits from the status line', () => {
  const now = '2026-11-28T10:00:00.000Z';
  it('reads the 5-hour and weekly windows Claude passes, with reset times in seconds', () => {
    const r = limitsFromStatusInput({ rate_limits: { five_hour: { used_percentage: 41.6, resets_at: 1795000000 }, seven_day: { used_percentage: 120 } } }, now)!;
    expect(r.fiveHour).toEqual({ pct: 41.6, resetsAt: new Date(1795000000_000).toISOString() });
    expect(r.week).toEqual({ pct: 100, resetsAt: null });
    expect(statusLineText(r)).toBe('5h 42% · wk 100%');
  });

  it('gives nothing for sessions without plan limits (API key, Bedrock)', () => {
    expect(limitsFromStatusInput({ model: {} }, now)).toBeNull();
    expect(limitsFromStatusInput({ rate_limits: { five_hour: null } }, now)).toBeNull();
    expect(statusLineText(null)).toBe('');
  });

  it('counts a window as empty once its reset time has passed', () => {
    const w = { pct: 80, resetsAt: '2026-11-28T09:00:00Z' };
    expect(current(w, Date.parse(now))).toEqual({ pct: 0, resetsAt: null });
    expect(current({ ...w, resetsAt: '2026-11-28T11:00:00Z' }, Date.parse(now))).toMatchObject({ pct: 80 });
  });

  it('knows how far into the window we are, for the even-pace mark', () => {
    // Resets in 1h of a 5h window: 80 % through.
    expect(elapsed({ pct: 50, resetsAt: '2026-11-28T11:00:00Z' }, FIVE_HOURS, Date.parse(now))).toBeCloseTo(0.8);
    expect(elapsed({ pct: 50, resetsAt: null }, FIVE_HOURS, Date.parse(now))).toBeNull();
  });
});

describe('usage from transcripts', () => {
  const msg = (o: Record<string, unknown> = {}) =>
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-11-28T09:00:00Z',
      cwd: 'C:\\Projekte\\cockpit',
      requestId: 'req_1',
      message: { id: 'msg_1', model: 'claude-opus-5-5', usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 30 } },
      ...o,
    });

  it('reads an assistant message’s tokens, model and project', () => {
    expect(parseUsageLine(msg())).toEqual({
      key: 'msg_1:req_1',
      at: Date.parse('2026-11-28T09:00:00Z'),
      model: 'claude-opus-5-5',
      project: 'cockpit',
      input: 2,
      cacheWrite: 100,
      cacheRead: 5000,
      output: 30,
    });
  });

  it('ignores prompts, broken lines and Claude Code’s own synthetic messages', () => {
    expect(parseUsageLine('{"type":"user","message":{"content":"usage assistant"}}')).toBeNull();
    expect(parseUsageLine('{"usage" "assistant"')).toBeNull();
    expect(parseUsageLine(msg({ message: { id: 'x', model: '<synthetic>', usage: { output_tokens: 0 } } }))).toBeNull();
  });

  const e = (key: string, at: string, project: string, model: string, output: number): UsageEntry => ({ key, at: Date.parse(at), project, model, input: 0, cacheWrite: 0, cacheRead: 10, output });

  it('counts a message once, even when logged per content block or in a resumed transcript', () => {
    const now = Date.parse('2026-11-28T12:00:00');
    const s = summarize([e('a', '2026-11-28T09:00:00', 'cockpit', 'claude-opus-5-5', 30), e('a', '2026-11-28T09:00:00', 'cockpit', 'claude-opus-5-5', 30)], now);
    expect(s.week).toEqual({ tokens: 30, cacheRead: 10, output: 30, messages: 1 });
  });

  it('sums today and the last 7 days, by project, model and day, biggest first', () => {
    const now = Date.parse('2026-11-28T12:00:00');
    const s = summarize(
      [
        e('1', '2026-11-28T09:00:00', 'cockpit', 'claude-opus-5-5', 100),
        e('2', '2026-11-27T09:00:00', 'kanban', 'claude-haiku-5-5', 300),
        e('3', '2026-11-22T00:30:00', 'cockpit', 'claude-opus-5-5', 50),
        e('4', '2026-11-21T23:00:00', 'cockpit', 'claude-opus-5-5', 999), // 8 days ago: out
      ],
      now,
    );
    expect(s.today.tokens).toBe(100);
    expect(s.week.tokens).toBe(450);
    expect(s.byProject.map((r) => [r.name, r.tokens])).toEqual([
      ['kanban', 300],
      ['cockpit', 150],
    ]);
    expect(s.byModel.map((r) => r.name)).toEqual(['haiku-5-5', 'opus-5-5']);
    expect(s.byDay).toHaveLength(7);
    expect(s.byDay[0]).toMatchObject({ name: '2026-11-22', tokens: 50 });
    expect(s.byDay[6]).toMatchObject({ name: '2026-11-28', tokens: 100 });
  });

  it('writes token counts short', () => {
    expect([compact(950), compact(1234), compact(56_789), compact(3_400_000), compact(2.5e9)]).toEqual(['950', '1.2k', '57k', '3.4M', '2.5B']);
    expect(modelName('claude-sonnet-5-5-20261001')).toBe('sonnet-5-5');
  });
});
