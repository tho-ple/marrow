import { describe, expect, it } from 'vitest';
import { addRequirements, chunks, diffMentions, findCodeRefs, findSymbolLine, importsOf, mentionsViaTests, resolvePath, subjectByName } from './coderefs';

describe('code references in docs', () => {
  it('finds paths with a function or test name, short file names and line numbers', () => {
    const refs = findCodeRefs('`src/core/hookFile.ts › installHook`, `main.ts › guardNetwork` and src/x.cs:42');
    expect(refs.map((r) => [r.path, r.symbol, r.line])).toEqual([
      ['src/core/hookFile.ts', 'installHook', null],
      ['main.ts', 'guardNetwork', null],
      ['src/x.cs', null, 42],
    ]);
  });

  it('takes a whole test name up to the next name, and skips urls, versions and Windows paths', () => {
    const [r] = findCodeRefs('T03  test/e2e/terminal.spec.ts › closing a running tab asks first  +  T32 (toast)');
    expect(r.symbol).toBe('closing a running tab asks first');
    expect(findCodeRefs('see https://x.com/a.js, v1.2.3, %APPDATA%\\cockpit\\cockpit-hook.js')).toEqual([]);
  });

  it('resolves a short name only when one file has it', () => {
    const files = ['src/main/main.ts', 'src/core/a.ts', 'test/a.ts'];
    expect(resolvePath('main.ts', files)).toBe('src/main/main.ts');
    expect(resolvePath('a.ts', files)).toBeNull();
    expect(resolvePath('core/a.ts', files)).toBe('src/core/a.ts');
    expect(resolvePath('SRC/Core/A.ts', files)).toBe('src/core/a.ts');
  });

  it('finds the definition of a function and the line of a test, also from a shortened name', () => {
    const code = "import { installHook } from 'x';\n\nexport async function installHook(p) {\n}\n\nit('closing a running tab asks first; closing an ended one does not', () => {});\n";
    expect(findSymbolLine(code, 'installHook')).toBe(3);
    expect(findSymbolLine(code, 'closing a running tab asks first; …')).toBe(6);
    expect(findSymbolLine(code, 'nothing like this')).toBeNull();
  });
});

describe('where the docs talk about a changed file', () => {
  const debrief = '# Debrief\n\n## Critical parts\n\n- **Settings get changed.** Before that a backup is written.\n  `src/core/hookFile.ts › installHook`, `main.ts › setupHook`.\n\n## Other\n\nNothing here.\n';
  const testplan = '## Map\n\n```\nT05  src/core/integration.test.ts › keeps the hooks\n     src/core/integration.test.ts › leaves a broken file alone\nT06  src/core/board.test.ts › lanes\n```\n';
  const files = ['src/core/hookFile.ts', 'src/main/main.ts', 'src/core/integration.test.ts', 'src/core/board.test.ts', 'src/core/other.ts'];

  it('names the doc, its section and the IDs for each changed file, and leaves unmentioned files out', () => {
    const m = diffMentions(
      [
        { rel: '.work/K-1/debrief.md', md: debrief },
        { rel: '.work/K-1/testplan.md', md: testplan },
      ],
      files,
      ['src/core/hookFile.ts', 'src/main/main.ts', 'src/core/integration.test.ts', 'src/core/other.ts'],
    );
    expect(m.get('src/core/hookFile.ts')).toEqual([
      { doc: '.work/K-1/debrief.md', section: 'Critical parts', text: expect.stringContaining('Settings get changed.'), line: 4, ids: [] },
    ]);
    expect(m.get('src/main/main.ts')?.[0].section).toBe('Critical parts');
    expect(m.get('src/core/integration.test.ts')?.map((x) => [x.line, x.ids])).toEqual([
      [3, ['T05']],
      [4, ['T05']],
    ]);
    expect(m.has('src/core/other.ts')).toBe(false);
  });

  it('splits a doc into list items, paragraphs and code lines under their heading', () => {
    expect(chunks(debrief).map((c) => [c.section, c.line])).toEqual([
      ['Critical parts', 4],
      ['Other', 9],
    ]);
  });
});

describe('implementation files through the tests the docs name', () => {
  const files = ['src/core/board.ts', 'src/core/board.test.ts', 'src/core/status.ts', 'src/core/lonely.ts', 'Shop/OrderService.cs', 'Shop.Tests/OrderServiceTests.cs'];

  it('follows relative imports and test names', () => {
    expect(importsOf('src/core/board.test.ts', "import { a } from './board';\nimport type { S } from './status';\nimport { x } from 'vitest';", files)).toEqual(['src/core/board.ts', 'src/core/status.ts']);
    expect(subjectByName('Shop.Tests/OrderServiceTests.cs', files)).toBe('Shop/OrderService.cs');
    expect(subjectByName('src/core/board.test.ts', files)).toBe('src/core/board.ts');
    expect(subjectByName('src/core/board.ts', files)).toBeNull();
  });

  it('ties a changed file to the docs through a test that covers it, with the requirements behind the test', () => {
    const m = diffMentions([{ rel: '.work/K/testplan.md', md: '```\nT09  src/core/board.test.ts › keeps an attach\n```\n' }], files, ['src/core/board.ts', 'src/core/board.test.ts', 'src/core/lonely.ts']);
    mentionsViaTests(m, ['src/core/board.ts', 'src/core/board.test.ts', 'src/core/lonely.ts'], files, () => "import { a } from './board';");
    expect(m.get('src/core/board.ts')).toEqual([expect.objectContaining({ via: 'src/core/board.test.ts', ids: ['T09'], doc: '.work/K/testplan.md' })]);
    expect(m.has('src/core/lonely.ts')).toBe(false);
    addRequirements(m, { requirements: [{ id: 'SES-5', text: 'Attach by drag', doneWhen: null, section: '' }], tests: [{ id: 'T09', level: 'unit', reqs: ['SES-5'], text: '', section: '' }] });
    expect(m.get('src/core/board.ts')![0].reqs).toEqual([{ id: 'SES-5', text: 'Attach by drag' }]);
  });
});
