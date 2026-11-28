import { describe, expect, it } from 'vitest';
import { checkSpec } from './checks';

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
