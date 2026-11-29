import { describe, expect, it } from 'vitest';
import { autonomy, parseSnapshot, runPrompt, snapshotText, DEFAULT_WORKFLOW, newNode, parseRun, parseWorkflow, serializeWorkflow, validate, workflowHeadline, workflowPrompt, workflowStatus, type Workflow } from './workflows';

const wf = (): Workflow => {
  const r = parseWorkflow(DEFAULT_WORKFLOW);
  if (!r.ok) throw new Error(r.error);
  return r.wf;
};

describe('the workflow file', () => {
  it('reads the default: steps, checks with commands and loops, a gate', () => {
    const w = wf();
    expect(w.name).toBe('Dependency update');
    expect(w.nodes.map((n) => `${n.kind}:${n.id}`)).toEqual(['step:bump', 'step:fix', 'check:types', 'check:tests', 'check:lockfile', 'gate:before-pr', 'step:pr']);
    const tests = w.nodes.find((n) => n.id === 'tests')!;
    expect(tests).toMatchObject({ run: 'npm test', loop: 'fix', max: 3, show: 'always', evidence: 'output' });
    expect(w.nodes.find((n) => n.id === 'types')!.show).toBe('on-fail');
    expect(w.nodes.find((n) => n.id === 'before-pr')!.stop).toBe('on-fail');
    expect(w.notes).toMatch(/unrelated dependencies/);
  });

  it('survives a round trip through the editor unchanged', () => {
    const w = wf();
    const again = parseWorkflow(serializeWorkflow(w));
    expect(again.ok && again.wf).toEqual(w);
  });

  it('derives an id from the text when none is given', () => {
    const r = parseWorkflow('---\nname: x\nnodes:\n  - step: Bump React\n  - check: Tests pass\n---\n');
    expect(r.ok && r.wf.nodes.map((n) => n.id)).toEqual(['bump-react', 'tests-pass']);
  });

  it('says what is wrong instead of guessing', () => {
    expect(parseWorkflow('no front')).toEqual({ ok: false, error: expect.stringMatching(/frontmatter/) });
    expect(parseWorkflow('---\nnodes:\n  - foo: bar\n---\n')).toEqual({ ok: false, error: 'node 1 needs "step:", "check:" or "gate:"' });
    expect(parseWorkflow('---\nnodes:\n  - step: a\n    id: x\n  - step: b\n    id: x\n---\n')).toEqual({ ok: false, error: 'id "x" appears twice' });
    expect(parseWorkflow('---\nnodes:\n  - check: a\n    loop: later\n  - step: later\n---\n')).toMatchObject({ ok: false, error: expect.stringMatching(/earlier step/) });
  });

  it('flags empty nodes and loops onto a check', () => {
    const w = wf();
    w.nodes.push({ ...newNode('check', w.nodes.map((n) => n.id)), loop: 'types' });
    expect(validate(w)).toEqual(['check 8 has no text', '"check-1" must loop back to a step']);
  });

  it('is automated unless a gate always stops', () => {
    const w = wf();
    expect(autonomy(w)).toMatchObject({ automated: true, label: 'automated · stops only on a failed check' });
    w.nodes.find((n) => n.kind === 'gate')!.stop = 'always';
    expect(autonomy(w)).toMatchObject({ automated: false, stops: 1 });
  });
});

describe('the prompt', () => {
  it('numbers the nodes, fills in the key and states the run.md contract', () => {
    const p = workflowPrompt(wf(), 'APP-3');
    expect(p).toContain('1. [bump] Update the package');
    expect(p).toContain('4. [tests] Check: Tests pass. Run `npm test`: exit code 0 is a pass. Evidence: save the command output');
    expect(p).toContain('go back to [fix] and try again, at most 3 times');
    expect(p).toContain('6. [before-pr] Gate "Before the PR": if a check before it failed');
    expect(p).toContain('7. [pr] /open-pr APP-3');
    expect(p).toContain('.work/APP-3/run.md');
  });
});

describe('the snapshot', () => {
  it('carries the compiled steps and still reads back as the same workflow', () => {
    const text = snapshotText(wf(), 'APP-3');
    expect(text).toContain('## How to run');
    expect(text).toContain('7. [pr] /open-pr APP-3');
    const back = parseSnapshot(text);
    expect(back.ok && back.wf).toEqual(wf());
    expect(runPrompt(wf(), 'APP-3')).toBe('Run the workflow "Dependency update" for APP-3: follow "How to run" in .work/APP-3/workflow.md.');
  });
});

describe('run.md and the report', () => {
  const run = parseRun(['- [x] bump · react 18 → 19', '- [x] fix · two imports', '- [x] types', '- [!] tests · 2 failing', '- [x] tests · all green after the fix', '- [x] lockfile', '- [x] before-pr', '- [x] pr · #12'].join('\n'));

  it('keeps the last line per node', () => {
    expect(run.get('tests')).toEqual({ mark: 'done', text: 'all green after the fix' });
    expect(run.size).toBe(7);
  });

  it('trusts Cockpit’s re-run over the agent and shows only what my preferences want', () => {
    const s = workflowStatus({
      wf: wf(),
      run,
      verified: { at: '2026-11-29T10:00:00Z', results: [{ id: 'types', ok: true, code: 0, tail: '', ms: 1 }, { id: 'tests', ok: false, code: 1, tail: '1 failed', ms: 1 }] },
      runChangedAt: '2026-11-29T09:00:00Z',
      evidence: ['.work/APP-3/evidence/lockfile.diff'],
      working: false,
    });
    // types passes and is on-fail: hidden. lockfile is on-fail too and passes (agent, no command).
    expect(s.hidden).toBe(2);
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]).toMatchObject({ id: 'tests', state: 'fail', source: 'cockpit', disagrees: true, output: '1 failed' });
    expect(s.complete).toBe(true);
    expect(s.needsVerify).toBe(false);
    expect(workflowHeadline(s, false)).toEqual({ tone: 'you', text: 'Check failed: Tests pass' });
    expect(s.nodes.find((n) => n.id === 'tests')!.state).toBe('fail');
  });

  it('asks for a re-run once the agent is through, and is green after it', () => {
    const base = { wf: wf(), run, runChangedAt: '2026-11-29T09:00:00Z', evidence: [], working: false };
    const before = workflowStatus({ ...base, verified: null });
    expect(before.needsVerify).toBe(true);
    expect(before.rows.find((r) => r.id === 'tests')!.state).toBe('claimed');
    expect(workflowHeadline(before, false).text).toBe('Verifying the checks…');
    const after = workflowStatus({ ...base, verified: { at: '2026-11-29T10:00:00Z', results: [{ id: 'types', ok: true, code: 0, tail: '', ms: 1 }, { id: 'tests', ok: true, code: 0, tail: 'ok', ms: 1 }] } });
    expect(workflowHeadline(after, false)).toEqual({ tone: 'done', text: 'Verified: 3/3 checks pass' });
  });

  it('shows where the agent is, and when it waits at a gate', () => {
    const half = parseRun('- [x] bump\n');
    const s = workflowStatus({ wf: wf(), run: half, verified: null, runChangedAt: null, evidence: [], working: true });
    expect(s.nodes.map((n) => n.state)).toEqual(['done', 'now', 'todo', 'todo', 'todo', 'todo', 'todo']);
    expect(workflowHeadline(s, true)).toEqual({ tone: 'busy', text: 'Dependency update: Fix what the update broke' });
    const waiting = workflowStatus({ wf: wf(), run: parseRun('- [x] bump\n- [?] before-pr · tests still red'), verified: null, runChangedAt: null, evidence: [], working: false });
    expect(workflowHeadline(waiting, false)).toEqual({ tone: 'you', text: 'Waits at “Before the PR”' });
  });
});
