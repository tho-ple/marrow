import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { watchTree } from './watch';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('watching a folder for changed docs', () => {
  let dir: string | undefined;
  let stop: (() => void) | undefined;
  afterEach(async () => {
    stop?.();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('reports quick repeated writes to a doc as one change', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'cockpit-watch-'));
    await mkdir(path.join(dir, '.work', 'A-1'), { recursive: true });
    const batches: string[][] = [];
    stop = watchTree(dir, (rels) => batches.push(rels), 100);
    await wait(100);

    const file = path.join(dir, '.work', 'A-1', 'spec.md');
    for (let i = 0; i < 5; i++) await writeFile(file, `# v${i}`);
    await wait(600);

    expect(batches).toHaveLength(1);
    expect(batches[0]).toContain('.work/A-1/spec.md');
  });

  it('ignores changes inside node_modules', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'cockpit-watch-'));
    await mkdir(path.join(dir, 'node_modules', 'x'), { recursive: true });
    const batches: string[][] = [];
    stop = watchTree(dir, (rels) => batches.push(rels), 100);
    await wait(100);

    await writeFile(path.join(dir, 'node_modules', 'x', 'README.md'), '# x');
    await wait(500);

    expect(batches).toEqual([]);
  });
});
