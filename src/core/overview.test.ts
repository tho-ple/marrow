import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildOverview, orderDocs, parseEntry, section } from './overview';

describe('work item overview', () => {
  it('reads the date and leading word of hand-kept and Cockpit log entries', () => {
    expect(parseEntry('2026-11-28 · spec · passed (answer) · my answers')).toEqual({ date: '2026-11-28', topic: 'spec', text: 'passed (answer) · my answers' });
    expect(parseEntry('2026-11-28 17:04 · spec · ok → work')).toEqual({ date: '2026-11-28 17:04', topic: 'spec', text: 'ok → work' });
    expect(parseEntry('2026-11-28 · build (early, my decision) · viewer built')).toMatchObject({ topic: null, text: 'build (early, my decision) · viewer built' });
    expect(parseEntry('2026-11-28 · intake')).toEqual({ date: '2026-11-28', topic: null, text: 'intake' });
  });

  it('shows the log as one timeline, whatever phases old entries name (VIEW-2)', () => {
    const md = `---\nkey: K-1\ntitle: T\ntrack: feature\nphase: build\n---\n\n# Log\n\n- 2026-11-28 · intake · passed\n- 2026-11-28 · spec · passed\n- 2026-11-28 · slice · skipped (my call)\n- 2026-11-28 · build · built. Waiting for my manual checks.\n`;
    const o = buildOverview(md);
    expect(o.front.phase).toBe('work');
    expect(o.log.map((e) => [e.date, e.topic])).toEqual([
      ['2026-11-28', 'intake'],
      ['2026-11-28', 'spec'],
      ['2026-11-28', 'slice'],
      ['2026-11-28', 'build'],
    ]);
    expect(o.latest?.text).toContain('Waiting');
    expect(o.waiting).toBe(true);
    expect(o.allDone).toBe(false);
  });

  it('lists the docs oldest first and leaves task.md out (VIEW-1)', () => {
    const docs = [
      { name: 'zz-notes.md', created: 30 },
      { name: 'task.md', created: 1 },
      { name: 'plan.md', created: 20 },
      { name: 'spec.md', created: 10 },
      { name: 'b.md', created: 20 },
    ];
    expect(orderDocs(docs).map((d) => d.name)).toEqual(['spec.md', 'b.md', 'plan.md', 'zz-notes.md']);
  });

  it('finds a section of the hand-off', () => {
    const handoff = '# Handoff\n\n## Done\n- a\n\n## Next\n1. checks\n   - M01\n\n## Open questions\n- None.\n';
    expect(section(handoff, /^next$/i)).toBe('1. checks\n   - M01');
    expect(section(handoff, /^open questions/i)).toBe('- None.');
    expect(section(handoff, /^missing$/i)).toBeNull();
  });

  const real = 'C:/Projekte/cockpit/.work/COCKPIT-3/task.md';
  it.runIf(existsSync(real))('reads COCKPIT-3’s own task.md as one dated list, in work (FLOW-4, VIEW-2)', () => {
    const o = buildOverview(readFileSync(real, 'utf8'));
    expect(o.front.phase).toBe('work');
    expect(o.log.length).toBeGreaterThan(3);
    expect(o.log.every((e) => /^\d{4}-\d{2}-\d{2}/.test(e.date))).toBe(true);
  });
});
