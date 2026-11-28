import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findMarkdown, groupDocs } from './docs';

describe('document list', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('groups ticket docs by ticket and lists them in workflow order', () => {
    const groups = groupDocs([
      '.work/COCKPIT-1/handoff.md',
      '.work/COCKPIT-1/zz-notes.md',
      '.work/COCKPIT-1/spec.md',
      '.work/COCKPIT-1/ticket.md',
      '.work/COCKPIT-1/testplan.md',
      '.work/COCKPIT-1/task.md',
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].title).toBe('COCKPIT-1');
    expect(groups[0].files.map((f) => f.name)).toEqual(['ticket', 'task', 'spec', 'testplan', 'handoff', 'zz-notes']);
  });

  it('sorts tickets by number, so 10 comes after 2', () => {
    const groups = groupDocs(['.work/APP-10/spec.md', '.work/APP-2/spec.md']);
    expect(groups.map((g) => g.title)).toEqual(['APP-2', 'APP-10']);
  });

  it('puts markdown outside the ticket folders under Other docs, after the tickets', () => {
    const groups = groupDocs(['README.md', '.work/APP-1/spec.md', 'docs/setup.md']);
    expect(groups.map((g) => g.title)).toEqual(['APP-1', 'Other docs']);
    expect(groups[1].files.map((f) => f.name)).toEqual(['docs/setup', 'README']);
  });

  it('finds markdown files in a folder and skips node_modules, .git and dist', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'cockpit-docs-'));
    for (const rel of ['README.md', '.work/A-1/spec.md', 'node_modules/x/README.md', '.git/notes.md', 'dist/a.md', 'src/code.ts']) {
      await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
      await writeFile(path.join(dir, rel), '# x');
    }
    expect(await findMarkdown(dir)).toEqual(['.work/A-1/spec.md', 'README.md']);
  });
});
