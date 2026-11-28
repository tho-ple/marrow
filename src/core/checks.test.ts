import { describe, expect, it } from 'vitest';
import { archgatePrecheck, checkShape, checkSpec, checkTestplan } from './checks';

const SPEC = `# Spec: Export (SHOP-1)

## What it does

### Export
- **EXP-1** When I click "Export", the app downloads a CSV of my orders. Done when: one row per order.
- **EXP-2** Orders without lines are skipped. Done when: an empty order is not in the file.

## Why each requirement exists
AC1 button on the orders page · AC2 one row per order

\`\`\`
AC1  ── EXP-1
AC2  ── EXP-1..2
\`\`\`
`;
const TICKET = '## Acceptance criteria\n- A button\n- One row per order\n';

describe('spec check', () => {
  it('passes a spec whose requirements all have a done-when and sit in the criteria map', () => {
    const r = checkSpec(SPEC, TICKET);
    expect(r.problems).toEqual([]);
    expect(r.summary).toMatch(/2 requirements/);
  });

  it('names each missing done-when, unmapped requirement, duplicate and missing ticket criterion', () => {
    const spec = SPEC.replace('Done when: an empty order is not in the file.', '')
      .replace('AC2  ── EXP-1..2', 'AC2  ── EXP-1')
      .replace('- **EXP-2**', '- **EXP-1** dup\n- **EXP-2**');
    const r = checkSpec(spec, TICKET + '- A third one\n');
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual(
      expect.arrayContaining([
        'EXP-1 is used twice',
        'EXP-2 has no "Done when:"',
        expect.stringMatching(/^EXP-2 is in no AC line/),
        'ticket criterion AC3 is missing from the map',
      ]),
    );
  });

  it('warns over the token budget', () => {
    expect(checkSpec(SPEC + 'x'.repeat(11_000), TICKET).problems[0]).toMatch(/over its budget of 2500/);
  });
});

describe('test plan check', () => {
  const TP = `## What we test

### Export
- **T01** unit · EXP-1 EXP-2. Orders → CSV rows, empty order skipped. → src/export.test.ts › skips orders without lines
- **M01** manual · EXP-1. Click Export in the real app.
`;
  const repo = { files: ['src/export.test.ts'], read: () => "it('skips orders without lines', () => {})" };

  it('passes when every requirement is covered and each build link points at a real test', () => {
    const r = checkTestplan(SPEC, TP, repo);
    expect(r.problems).toEqual([]);
    expect(r.summary).toMatch(/1 automated, 1 manual · 2\/2 requirements covered · 1 links checked/);
  });

  it('finds uncovered requirements, unknown IDs, lines that do not parse and dead links', () => {
    const tp = TP.replace('EXP-1 EXP-2.', 'EXP-1 EXP-9.').replace('skips orders without lines', 'gone') + '- **T02** checks something without a dot\n';
    const r = checkTestplan(SPEC, tp, repo);
    expect(r.problems).toEqual(
      expect.arrayContaining([
        "T01 names EXP-9, which isn't in the spec",
        `EXP-2 has no test and isn't under "## Not tested"`,
        expect.stringMatching(/T02 doesn't parse/),
        'T01: "gone" not found in src/export.test.ts',
      ]),
    );
  });

  it('accepts a requirement listed under "Not tested", and ignores an arrow inside the sentence', () => {
    const tp = TP.replace('EXP-1 EXP-2.', 'EXP-1.').replace(' → src/export.test.ts › skips orders without lines', '') + '\n## Not tested\n- EXP-2 · covered by the CSV library\n';
    expect(checkTestplan(SPEC, tp, repo).problems).toEqual([]);
  });
});

describe('doc shape check', () => {
  it('lists the headings a handoff is missing', () => {
    const r = checkShape('handoff.md', '# Handoff\n\n## Done\n- x\n\n## Next\n1. y\n');
    expect(r.problems).toEqual(['missing "## Goal"', 'missing "## Now"', 'missing "## Open questions"', 'missing "## Key files"']);
  });

  it('wants a real level in arch-gate.md', () => {
    expect(checkShape('arch-gate.md', '**Level:** maybe\n| Signal | Spec |').problems).toEqual(['"**Level:**" must be none, note or architecture']);
  });
});

describe('arch-gate precheck', () => {
  it('decides level none for a small spec without signal words', () => {
    const p = archgatePrecheck(SPEC);
    expect(p).toMatchObject({ pass: true, requirements: 2, hits: [] });
    expect(p.reason).toMatch(/level none/);
  });

  it('sends a spec with a signal word to the skill and says where the word is', () => {
    const p = archgatePrecheck(SPEC.replace('Orders without lines are skipped.', 'Orders are stored in a new table.'));
    expect(p.pass).toBe(false);
    expect(p.hits).toEqual([expect.objectContaining({ signal: 'hard to undo', word: 'table', line: 7 })]);
  });

  it('sends a big spec to the skill even without signal words', () => {
    const many = Array.from({ length: 7 }, (_, i) => `- **EXP-${i + 3}** Shows row ${i}. Done when: visible.`).join('\n');
    const p = archgatePrecheck(SPEC.replace('## Why', `${many}\n\n## Why`));
    expect(p.pass).toBe(false);
    expect(p.reason).toMatch(/9 requirements > 6/);
  });

  it('ignores signal words under "Out of scope"', () => {
    expect(archgatePrecheck(SPEC + '\n## Out of scope\n- A REST API for partners.\n').pass).toBe(true);
  });
});
