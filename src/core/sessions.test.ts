import { describe, expect, it } from 'vitest';
import { assignProcesses, resumeCommand, stepName } from './sessions';
import { applyHookEvent } from './status';

describe('resuming a session', () => {
  it('runs claude --resume with the session id in its own folder', () => {
    expect(resumeCommand({ id: 'abc', cwd: 'C:\\Projekte\\cockpit' })).toEqual({ args: ['--resume', 'abc'], cwd: 'C:\\Projekte\\cockpit' });
  });
});

describe('session liveness', () => {
  const t = (s: string) => Date.parse(s);
  it('counts a session as closed when its claude process is gone', () => {
    const sessions = [{ id: 'a', startedAt: '2026-11-28T10:00:00Z' }];
    const known = new Map([['a', 42]]);
    expect(assignProcesses(sessions, [{ pid: 42, createdAt: t('2026-11-28T09:59:59Z') }], known).get('a')).toBe(42);
    expect(assignProcesses(sessions, [{ pid: 7, createdAt: t('2026-11-28T11:00:00Z') }], known).get('a')).toBeNull();
  });

  it('gives each session its own process, the newest one that already ran when it started', () => {
    const sessions = [
      { id: 'old', startedAt: '2026-11-28T08:00:00Z' },
      { id: 'new', startedAt: '2026-11-28T10:00:00Z' },
    ];
    const procs = [
      { pid: 1, createdAt: t('2026-11-28T07:59:58Z') },
      { pid: 2, createdAt: t('2026-11-28T09:59:58Z') },
    ];
    const r = assignProcesses(sessions, procs, new Map());
    expect(r.get('new')).toBe(2);
    expect(r.get('old')).toBe(1);
  });
});

describe('step name', () => {
  const now = '2026-11-28T10:00:00Z';
  it('is the first line of the first prompt, and my rename is never overwritten', () => {
    let s = applyHookEvent(null, { session_id: 'a', hook_event_name: 'SessionStart', cwd: 'C:\\x' }, {}, now)!;
    s = applyHookEvent(s, { session_id: 'a', hook_event_name: 'UserPromptSubmit', prompt: '\n  write the tests\nfor TERM-1' }, {}, now)!;
    s = applyHookEvent(s, { session_id: 'a', hook_event_name: 'UserPromptSubmit', prompt: 'and now something else' }, {}, now)!;
    expect(stepName(s, {})).toBe('write the tests');
    expect(stepName(s, { a: 'Test plan' })).toBe('Test plan');
  });
});
