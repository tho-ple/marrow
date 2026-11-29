import { describe, expect, it } from 'vitest';
import { entryState, inputOrder, nextWatch, shouldFire, wipCount, type Reminder } from './lanes';

describe('entryState (IDE-1)', () => {
  it('a question beats work, work beats waiting, nothing live is my turn', () => {
    expect(entryState(['working', 'needs-input'])).toBe('asks');
    expect(entryState(['ready', 'working'])).toBe('working');
    expect(entryState(['starting'])).toBe('working');
    expect(entryState(['ready', 'ended'])).toBe('ready');
    expect(entryState([])).toBe('ready');
  });
});

describe('inputOrder', () => {
  it('puts questions first, then the newest, and leaves out what works', () => {
    const e = [
      { id: 'a', state: 'ready' as const, updatedAt: '2026-11-29T10:00:00Z' },
      { id: 'b', state: 'working' as const, updatedAt: '2026-11-29T12:00:00Z' },
      { id: 'c', state: 'asks' as const, updatedAt: '2026-11-29T09:00:00Z' },
      { id: 'd', state: 'ready' as const, updatedAt: '2026-11-29T11:00:00Z' },
    ];
    expect(inputOrder(e).map((x) => x.id)).toEqual(['c', 'd', 'a']);
  });
});

describe('wipCount', () => {
  it('counts what asks or works with a live session', () => {
    expect(wipCount([{ state: 'asks', live: true }, { state: 'working', live: true }, { state: 'ready', live: true }, { state: 'ready', live: false }])).toBe(2);
  });
});

describe('reminders (IDE-6)', () => {
  const t0 = Date.parse('2026-11-29T10:00:00Z');
  const r = (when: Reminder['when'], at?: string): Reminder => ({ when, at, setAt: t0 });

  it('"when it needs my input" fires on the move into Input, not while it already waits', () => {
    const working = nextWatch(undefined, 'working', t0);
    const asks = nextWatch(working, 'asks', t0 + 1000);
    expect(shouldFire(r('input'), working, asks, t0 + 1000)).toBe(true);
    expect(shouldFire(r('input'), asks, nextWatch(asks, 'ready', t0 + 2000), t0 + 2000)).toBe(false);
    expect(shouldFire(r('input'), undefined, asks, t0)).toBe(false);
  });

  it('"waited 10 min" counts from when it got to Input or from when I set it, whichever is later', () => {
    const w = nextWatch(undefined, 'ready', t0 - 60 * 60_000);
    expect(shouldFire(r('idle10'), w, nextWatch(w, 'ready', t0 + 9 * 60_000), t0 + 9 * 60_000)).toBe(false);
    expect(shouldFire(r('idle10'), w, nextWatch(w, 'ready', t0 + 10 * 60_000), t0 + 10 * 60_000)).toBe(true);
    const busy = nextWatch(w, 'working', t0 + 11 * 60_000);
    expect(busy.inputSince).toBeNull();
    expect(shouldFire(r('idle10'), w, busy, t0 + 11 * 60_000)).toBe(false);
  });

  it('"at a time" fires at that local time; a time already past means tomorrow', () => {
    const local = (h: number, m: number) => {
      const d = new Date(t0);
      d.setHours(h, m, 0, 0);
      return d;
    };
    const set = local(14, 0).getTime();
    const rem = { when: 'time' as const, at: '15:00', setAt: set };
    const watch = nextWatch(undefined, 'working', set);
    expect(shouldFire(rem, watch, watch, local(14, 59).getTime(), local(14, 59))).toBe(false);
    expect(shouldFire(rem, watch, watch, local(15, 0).getTime(), local(15, 0))).toBe(true);
    const late = { when: 'time' as const, at: '09:00', setAt: set };
    expect(shouldFire(late, watch, watch, local(15, 0).getTime(), local(15, 0))).toBe(false);
  });
});
