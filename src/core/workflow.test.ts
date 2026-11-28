import { describe, expect, it } from 'vitest';
import { DEFAULT_WORKFLOW, moveTo, nextStep, parseWorkflow, phaseDone, switchTrack, type Workflow } from './workflow';

const wf = (text: string): Workflow => {
  const r = parseWorkflow(text);
  if (!r.ok) throw new Error(r.error);
  return r.workflow;
};

describe('workflow file', () => {
  it('loads the default tracks with their phases', () => {
    const w = wf(DEFAULT_WORKFLOW);
    expect(w.tracks.map((t) => t.id)).toEqual(['feature', 'improvement', 'bug', 'visual']);
    expect(w.tracks[0].phases.find((p) => p.id === 'pr')).toEqual({ id: 'pr', skill: '/open-pr', tool: null, review: true, auto: null });
    expect(w.tracks[0].phases.find((p) => p.id === 'arch-gate')?.auto).toBe('cockpit archgate-pre');
  });

  it.each([
    ['tracks:\n  feature:\n    phases:\n      - { skill: /spec }\n', /line 4: .*phase without "id"/],
    ['tracks:\n  feature:\n    phases:\n      - { id: a }\n      - { id: a }\n', /line 5: .*phase "a" appears twice/],
    ['tracks:\n  feature:\n    phases:\n      - { id: a, gate: hard }\n', /line 4: .*unknown key "gate"/],
    ['tracks:\n  feature:\n    phases: [\n', /line/],
    ['nothing: here\n', /needs a "tracks:"/],
  ])('gives a clear error naming the line for a broken file', (text, error) => {
    const r = parseWorkflow(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(error);
  });
});

describe('next step on the card', () => {
  const w = wf('tracks:\n  f:\n    phases:\n      - { id: spec, skill: /spec }\n      - { id: shot, tool: /screenshot }\n      - { id: slice }\n');
  it.each([
    ['spec', { kind: 'skill', command: '/spec K-1', label: 'next: /spec' }],
    ['shot', { kind: 'tool', command: '/screenshot', label: 'shot: /screenshot' }],
    ['slice', { kind: 'manual', label: 'slice: my work' }],
    ['done', { kind: 'done', label: 'done · archive' }],
  ])('phase %s offers the right one-line next step', (phase, expected) => {
    expect(nextStep(w, 'f', phase, 'K-1')).toMatchObject(expected);
  });
});

describe('moving through phases', () => {
  const w = wf(
    'tracks:\n  feature:\n    phases:\n      - { id: spec }\n      - { id: testplan }\n      - { id: build }\n  bug:\n    phases:\n      - { id: reproduce }\n      - { id: build }\n',
  );
  it('phase done goes to the next phase, and after the last one to done', () => {
    expect(phaseDone(w, 'feature', 'spec')).toMatchObject({ phase: 'testplan', what: 'spec · done → testplan' });
    expect(phaseDone(w, 'feature', 'build')).toMatchObject({ phase: 'done' });
  });
  it('can go back or skip to any phase of the track', () => {
    expect(moveTo(w, 'feature', 'build', 'spec')).toMatchObject({ phase: 'spec', what: 'build → spec (moved)' });
    expect(moveTo(w, 'feature', 'spec', 'build')).toMatchObject({ phase: 'build' });
    expect(moveTo(w, 'feature', 'spec', 'nope')).toBeNull();
  });
  it('switching track lands in the matching phase, or the first one and says so', () => {
    expect(switchTrack(w, { track: 'bug', phase: 'build' }, 'feature')).toMatchObject({ track: 'feature', phase: 'build' });
    const m = switchTrack(w, { track: 'bug', phase: 'reproduce' }, 'feature')!;
    expect(m).toMatchObject({ track: 'feature', phase: 'spec' });
    expect(m.what).toContain('no "reproduce" in feature');
  });
});
