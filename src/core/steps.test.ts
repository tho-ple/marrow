import { describe, expect, it } from 'vitest';
import { addCheck, buildStrip, DEFAULT_STEPS_YAML, headline, parseChecks, parseSteps, toggleCheck, type StepDef } from './steps';

const own: StepDef[] = [
  { id: 'review', label: 'review', run: '/review {KEY}', doc: 'review.md' },
  { id: 'pr', label: 'open PR', run: '/open-pr {KEY}', doc: 'pr.md' },
];
const doc = (name: string, changed = false) => ({ rel: `.work/K-1/${name}`, changed });

describe('my own steps (steps.yaml)', () => {
  it('reads the default file and names a broken one', () => {
    const r = parseSteps(DEFAULT_STEPS_YAML);
    expect(r.ok && r.steps.map((s) => [s.id, s.label, s.doc])).toEqual([
      ['validate', 'validate', 'validate.md'],
      ['review', 'review', 'review.md'],
      ['pr', 'open PR', 'pr.md'],
    ]);
    expect(parseSteps('steps:\n  - { id: x }\n')).toEqual({ ok: false, error: 'step "x" needs "run"' });
    expect(parseSteps('# nothing\n')).toEqual({ ok: true, steps: [] });
  });
});

describe('verify.md checklist', () => {
  it('adds, reads and ticks checks without touching the rest of the file', () => {
    const md = addCheck(addCheck(null, 'export opens in Excel'), '  works  on staging ');
    expect(md).toContain('# Verify');
    expect(parseChecks(md).map((c) => [c.text, c.done])).toEqual([
      ['export opens in Excel', false],
      ['works on staging', false],
    ]);
    const line = parseChecks(md)[1].line;
    const ticked = toggleCheck(md, line, true);
    expect(parseChecks(ticked).map((c) => c.done)).toEqual([false, true]);
    expect(ticked.replace('- [x] works', '- [ ] works')).toBe(md);
    expect(toggleCheck(md, 0, true)).toBe(md);
  });
});

describe('the status strip', () => {
  it('spec, then the agent’s docs oldest first, then checks and my steps', () => {
    const s = buildStrip({
      phase: 'work',
      key: 'K-1',
      docs: [doc('ticket.md'), doc('spec.md'), doc('design.md'), doc('tasks.md', true), doc('verify.md'), doc('review.md'), doc('task.md')],
      own,
      checks: [{ text: 'a', done: true, line: 4 }, { text: 'b', done: false, line: 5 }],
      working: true,
    });
    expect(s.map((x) => [x.label, x.state, x.note])).toEqual([
      ['spec', 'done', 'approved'],
      ['design', 'done', null],
      ['tasks', 'now', null],
      ['checks', 'todo', '1/2'],
      ['review', 'done', null],
      ['open PR', 'todo', null],
    ]);
    expect(s[2].changed).toBe(true);
    expect(s[5].run).toBe('/open-pr K-1');
    expect(s[4].run).toBeNull();
  });

  it('a written spec waits for my approval; nobody working means no doc is "now"', () => {
    const s = buildStrip({ phase: 'spec', key: 'K-1', docs: [doc('spec.md')], own: [], checks: [], working: false });
    expect(s.map((x) => [x.label, x.state, x.note])).toEqual([['spec', 'wait', 'draft']]);
    const w = buildStrip({ phase: 'work', key: 'K-1', docs: [doc('spec.md'), doc('plan.md')], own: [], checks: [], working: false });
    expect(w.map((x) => x.state)).toEqual(['done', 'done']);
  });
});

describe('the headline: whose turn it is', () => {
  const h = (o: Partial<Parameters<typeof headline>[0]>) => headline({ phase: 'work', hasSpec: true, sessions: [], unread: false, logWaits: false, ...o });
  it('says who has to act, most urgent first', () => {
    expect(h({ phase: 'spec', hasSpec: false })).toMatchObject({ text: 'No spec yet', action: 'start-spec' });
    expect(h({ phase: 'spec', hasSpec: false, hasTicket: false })).toMatchObject({ text: 'No ticket yet', action: 'add-ticket' });
    expect(h({ phase: 'spec', hasTicket: false })).toMatchObject({ action: 'approve-spec' });
    expect(h({ phase: 'spec' })).toMatchObject({ tone: 'you', action: 'approve-spec' });
    expect(h({ sessions: [{ status: 'working' }, { status: 'needs-input' }] })).toMatchObject({ tone: 'you', action: 'go-to-session' });
    expect(h({ sessions: [{ status: 'working' }] })).toMatchObject({ tone: 'busy', text: 'Agent is working' });
    expect(h({ unread: true })).toMatchObject({ text: 'New docs to review', action: 'start-session' });
    expect(h({ sessions: [{ status: 'ready' }] })).toMatchObject({ text: 'Agent is idle: your turn' });
    expect(h({})).toMatchObject({ text: 'No session running', action: 'start-session' });
    expect(h({ phase: 'done', sessions: [{ status: 'working' }] })).toMatchObject({ tone: 'done' });
  });
});
