import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildOverview, parseEntry, phaseDoc, section } from './overview';

const PHASES = ['spec', 'testplan', 'slice', 'build', 'debrief', 'pr', 'review', 'solution'];

describe('work item overview', () => {
  it('reads the phase and outcome of hand-kept and Cockpit log entries', () => {
    expect(parseEntry('2026-11-28 · spec · passed (answer) · my answers', PHASES)).toMatchObject({ date: '2026-11-28', phase: 'spec', outcome: 'passed' });
    expect(parseEntry('2026-11-28 17:04 · spec · done → testplan', PHASES)).toMatchObject({ phase: 'spec', outcome: 'passed', text: 'done → testplan' });
    expect(parseEntry('2026-11-28 · slice · skipped (my decision)', PHASES)).toMatchObject({ phase: 'slice', outcome: 'skipped' });
    expect(parseEntry('2026-11-28 · build (early, my decision) · viewer built', PHASES)).toMatchObject({ phase: 'build' });
    expect(parseEntry('2026-11-28 09:00 · build → spec (moved)', PHASES)).toMatchObject({ phase: 'build', outcome: 'moved' });
    expect(parseEntry('2026-11-28 · intake · passed', PHASES)).toMatchObject({ phase: 'intake' });
    expect(parseEntry('2026-11-28 · track feature → bug, phase spec', PHASES).phase).toBeNull();
  });

  it('shows done, skipped, current and coming phases with their docs and log', () => {
    const md = `---\nkey: K-1\ntitle: T\ntrack: feature\nphase: build\n---\n\n# Log\n\n- 2026-11-28 · intake · passed\n- 2026-11-28 · spec · passed\n- 2026-11-28 · slice · skipped (my call)\n- 2026-11-28 · build · built. Waiting for my manual checks.\n`;
    const o = buildOverview(md, PHASES, ['task.md', 'spec.md', 'testplan.md']);
    expect(o.phases.map((p) => [p.id, p.state, p.doc, p.entries.length])).toEqual([
      ['spec', 'done', 'spec.md', 1],
      ['testplan', 'done', 'testplan.md', 0],
      ['slice', 'skipped', null, 1],
      ['build', 'current', null, 1],
      ['debrief', 'todo', null, 0],
      ['pr', 'todo', null, 0],
      ['review', 'todo', null, 0],
      ['solution', 'todo', null, 0],
    ]);
    expect(o.other.map((e) => e.phase)).toEqual(['intake']);
    expect(o.latest?.text).toContain('Waiting');
    expect(o.waiting).toBe(true);
  });

  it('finds the doc of a phase and a section of the hand-off', () => {
    expect(phaseDoc('slice', ['Slices.md'])).toBe('Slices.md');
    const handoff = '# Handoff\n\n## Done\n- a\n\n## Next\n1. checks\n   - M01\n\n## Open questions\n- None.\n';
    expect(section(handoff, /^next$/i)).toBe('1. checks\n   - M01');
    expect(section(handoff, /^open questions/i)).toBe('- None.');
    expect(section(handoff, /^missing$/i)).toBeNull();
  });

  const real = 'C:/Projekte/cockpit/.work/COCKPIT-1/task.md';
  it.runIf(existsSync(real))('reads this ticket’s own task.md', () => {
    const o = buildOverview(readFileSync(real, 'utf8'), PHASES, ['spec.md', 'testplan.md', 'debrief.md']);
    // The file is live: the current phase is whatever it says now, never one the log skipped.
    expect(o.phases.find((p) => p.state === 'current')?.id).toBe(o.front.phase);
    expect(o.phases.find((p) => p.id === 'slice')?.state).toBe('skipped');
    expect(o.phases.find((p) => p.id === 'spec')!.entries.length).toBeGreaterThan(5);
  });
});
