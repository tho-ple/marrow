import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { changeLine, firstProblem, stale, swapKind, testArgs } from './live';

const { pick } = createRequire(import.meta.url)(path.resolve(__dirname, '../boot/boot.cjs')) as {
  pick: (s: Record<string, unknown>, alive: (pid: number) => boolean, exists: (id: string) => boolean) => { current: string; fellBack?: string; failed: string[] };
};

describe('swapKind', () => {
  const v = { 'main.js': 'a', 'preload.js': 'b', 'renderer/renderer.js': 'c', 'renderer/styles.css': 'd', 'main.js.map': 'e' };
  it('needs no restart when only the window differs', () => {
    expect(swapKind(v, { ...v, 'renderer/styles.css': 'x' })).toBe('window');
  });
  it('needs a restart when main, preload, hook or CLI differ, whatever else does', () => {
    expect(swapKind(v, { ...v, 'main.js': 'x', 'renderer/renderer.js': 'x' })).toBe('restart');
    expect(swapKind(v, { ...v, 'cockpit-hook.js': 'new' })).toBe('restart');
  });
  it('is nothing when only source maps differ', () => {
    expect(swapKind(v, { ...v, 'main.js.map': 'x' })).toBe('none');
  });
});

describe('the version a start runs (SAFE-2)', () => {
  const dead = () => false;
  const all = () => true;
  it('goes back to the last good one when the last start never came up', () => {
    const s = pick({ current: 'new', good: 'old', starting: { id: 'new', pid: 1 } }, dead, all);
    expect(s).toMatchObject({ current: 'old', fellBack: 'new', failed: ['new'] });
  });
  it('tries a new version once', () => {
    expect(pick({ current: 'new', good: 'old', starting: null }, dead, all)).toMatchObject({ current: 'new', failed: [] });
  });
  it('keeps a good version whose start was cut short', () => {
    expect(pick({ current: 'old', good: 'old', starting: { id: 'old', pid: 1 } }, dead, all).current).toBe('old');
  });
  it('runs as born when there is nothing else', () => {
    expect(pick({}, dead, (id) => id === 'born').current).toBe('born');
    expect(pick({ current: 'gone', good: 'gone' }, dead, (id) => id === 'born').current).toBe('born');
  });
});

it('runs the tests a change leads to, and all when the build itself changed', () => {
  expect(testArgs(['src/core/why.ts', 'src/renderer/styles.css'])).toEqual(['related', '--run', '--testTimeout=30000', 'src/core/why.ts', 'test/static.test.ts', 'test/brand.test.ts', 'test/typescale.test.ts']);
  expect(testArgs(['build.mjs', 'src/core/why.ts'])).toEqual(['run', '--testTimeout=30000']);
});

it('keeps the versions in use and the newest few', () => {
  expect(stale(['f', 'e', 'd', 'c', 'b', 'a', 'born'], ['b', null])).toEqual(['c', 'a']);
});

it('names the problem in one line', () => {
  expect(firstProblem("\n> tsc\n\x1b[31msrc/a.ts(3,1): error TS2304: Cannot find name 'x'.\x1b[0m\n")).toBe("src/a.ts(3,1): error TS2304: Cannot find name 'x'.");
  expect(firstProblem('RUN v5\n FAIL  src/a.test.ts > does it\nAssertionError: no')).toBe('FAIL  src/a.test.ts > does it');
});

it('names a change by its files', () => {
  expect(changeLine(['src/renderer/pane.ts'])).toBe('Changed pane.ts');
  expect(changeLine(['a/1', 'a/2', 'a/3', 'a/4', 'b/1'])).toBe('Changed 1, 2, 3 and 1 more');
});
