import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ErrorGate, errorText, formatEntry, writeEntry } from './crashLog';

const err = (message: string, stack = `Error: ${message}\n    at f (a.ts:1:2)\n    at g (b.ts:3:4)`) => ({ message, stack });

describe('the error log', () => {
  it('holds the message and stack, never the fields of what was thrown', () => {
    expect(JSON.stringify(errorText(Object.assign(new Error('no file'), { prompt: 'my secret prompt' })))).not.toContain('secret');
    expect(errorText({ prompt: 'my secret prompt' })).toEqual({ message: 'Thrown object', stack: '' });
    expect(errorText(undefined).message).toBe('Unknown error');
    expect(errorText('x'.repeat(5000)).message.length).toBeLessThan(700);
    const long = new Error('m');
    long.stack = 's'.repeat(50_000);
    expect(errorText(long).stack.length).toBeLessThan(4100);
  });

  it('writes one dated block per error, its message once', () => {
    expect(formatEntry('2026-12-01T10:00:00Z', 'main', err('no file'))).toBe('2026-12-01T10:00:00Z main: no file\n    at f (a.ts:1:2)\n    at g (b.ts:3:4)\n');
    expect(formatEntry('T', 'window', { message: 'm', stack: '' }, 3)).toBe('T window: m (and 3 more like it before)\n');
  });

  it('rotates at the cap and keeps one older file', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'crashlog-')), 'deep', 'errors.log');
    for (let i = 0; i < 40; i++) writeEntry(file, `${i} ${'x'.repeat(98)}\n`, 1000);
    expect(statSync(file).size).toBeLessThanOrEqual(1000);
    expect(existsSync(file.replace('errors.log', 'errors.1.log'))).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('39 ');
  });

  it('a log that cannot be written stays quiet', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'crashlog-'));
    expect(() => writeEntry(dir, 'x')).not.toThrow();
  });
});

describe('repeated errors', () => {
  it('the same one is written once a minute with a count, and shown once in ten', () => {
    const g = new ErrorGate();
    expect(g.take('main', err('a'), 0)).toEqual({ log: true, toast: true, repeated: 0 });
    for (let i = 1; i <= 100; i++) expect(g.take('main', err('a'), i).log).toBe(false);
    expect(g.take('main', err('a'), 61_000)).toEqual({ log: true, toast: false, repeated: 100 });
    expect(g.take('main', err('a'), 11 * 60_000)).toEqual({ log: true, toast: true, repeated: 0 });
    // Another place or another message is another error.
    expect(g.take('window', err('a'), 11 * 60_000).toast).toBe(true);
    expect(g.take('main', err('b'), 11 * 60_000).toast).toBe(true);
  });

  it('a flood of different ones is capped', () => {
    const g = new ErrorGate();
    const logged = Array.from({ length: 200 }, (_, i) => g.take('main', err(`e${i}`), i)).filter((x) => x.log).length;
    expect(logged).toBe(30);
    expect(g.take('main', err('later'), 62_000).log).toBe(true);
  });
});
