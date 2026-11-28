import { describe, expect, it } from 'vitest';
import { buildBrief, gistOf } from './brief';

const TICKET = `# SHOP-7: Export orders

> Written at intake on 2026-11-28. This is the input to the work item; it is not edited afterwards.

## Description
Customers want their orders as a file.

## Scope
- CSV only

## Acceptance criteria
1. A button "Export" on the orders page
2. One row per order,
   also for old orders
`;

describe('what the work item is about', () => {
  it('without a spec, takes description, scope and criteria from the ticket', () => {
    const b = buildBrief([{ name: 'ticket.md', md: TICKET }, { name: 'task.md', md: '---\nkey: SHOP-7\n---\n' }]);
    expect(b).toMatchObject({ source: 'ticket', file: 'ticket.md', requirements: null });
    expect(b.summary).toBe('Customers want their orders as a file.\n\n**Scope**\n\n- CSV only');
    expect(b.criteria).toEqual(['A button "Export" on the orders page', 'One row per order, also for old orders']);
  });

  it('with a spec, takes its "In short" (numbered heading too) and counts the requirements', () => {
    const spec = '# Spec\n\nTrack: **Feature** · Status: draft\n\n## 1. In short\n- Orders export as CSV.\n\n## What it does\n- **EXP-1** Export. Done when: file.\n- **EXP-2** Skip empty. Done when: none.\n';
    const b = buildBrief([{ name: 'ticket.md', md: TICKET }, { name: 'spec.md', md: spec }]);
    expect(b).toMatchObject({ source: 'spec', file: 'spec.md', summary: '- Orders export as CSV.', requirements: 2, criteria: [] });
  });

  it('a ticket pasted without headings still gives its first paragraphs', () => {
    expect(buildBrief([{ name: 'ticket.md', md: '# K-1: Tidy\n\nMove the helpers.\n\nAnd rename them.\n' }]).summary).toBe('Move the helpers.\n\nAnd rename them.');
  });

  it('with neither, says so', () => {
    expect(buildBrief([{ name: 'notes.md', md: '# Notes' }]).source).toBe('none');
  });
});

describe('a doc in one line', () => {
  it('gives its title and first real paragraph, skipping meta lines, and clips long text', () => {
    const g = gistOf('arch-gate.md', `# COCKPIT-2: arch-gate\n\n**Status:** backlog · written 2026-11-28\n\n## Problem\n${'AI writes code. '.repeat(30)}\n`);
    expect(g.title).toBe('COCKPIT-2: arch-gate');
    expect(g.gist.startsWith('AI writes code.')).toBe(true);
    expect(g.gist.endsWith(' …')).toBe(true);
    expect(g.gist.length).toBeLessThanOrEqual(182);
  });

  it('falls back to the note under the title, and to the file name without a title', () => {
    expect(gistOf('from-K-4.md', '# K-4\n\n> Written at intake.\n').gist).toBe('Written at intake.');
    expect(gistOf('scratch.md', 'just text').title).toBe('scratch');
  });
});
