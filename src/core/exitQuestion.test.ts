import { describe, expect, it } from 'vitest';
import { exitQuestion, type Running } from './exitQuestion';

const s = (name: string, status: Running['status'] = 'ready', kind: Running['kind'] = 'claude'): Running => ({ name, status, kind });

describe('Exit while sessions run', () => {
  it('asks nothing when nothing runs', () => expect(exitQuestion([])).toBeNull());

  it('says how many run and which work', () => {
    expect(exitQuestion([s('Export orders', 'working'), s('Fix login'), s('pwsh', 'ready', 'shell')])).toBe(
      '2 Claude sessions and 1 shell run in Marrow; exiting ends them all. Working now: “Export orders”. Claude sessions can be resumed later with Open.',
    );
    expect(exitQuestion([s('pwsh', 'ready', 'shell')])).toBe('1 shell runs in Marrow; exiting ends it.');
    expect(exitQuestion([s('a', 'needs-input')])).toContain('Asks you something: “a”.');
  });

  it('names three at most, one line each', () => {
    const q = exitQuestion([1, 2, 3, 4, 5].map((i) => s(`job ${i}\nmore`, 'working')))!;
    expect(q).toContain('Working now: “job 1”, “job 2”, “job 3” and 2 more.');
    expect(exitQuestion([s('a', 'working'), s('b', 'working')])).toContain('“a” and “b”.');
    expect(exitQuestion([s('x'.repeat(80), 'working')])).toContain(`“${'x'.repeat(39)}…”`);
  });
});
