import { describe, expect, it } from 'vitest';
import { afterCheck, autonomy, compileWorkflow, continuePrompt, DEFAULT_WORKFLOW, newRun, parseWorkflow, serializeWorkflow, summarizeRun, validate, type RunEvent, type RunFile, type Workflow } from './workflow';

const wf = (): Workflow => {
  const r = parseWorkflow('dependency-update', DEFAULT_WORKFLOW);
  if (!r.ok) throw new Error(r.error);
  return r.wf;
};
const ctx = { key: 'K-1', cli: 'C:/data/cockpit-cli.js', repo: 'C:/repo' };
const run = (...events: Array<Partial<RunEvent> & Pick<RunEvent, 'node' | 'kind'>>): RunFile => ({ ...newRun(wf(), new Date(0)), events: events.map((e) => ({ at: '2026-11-29T10:00:00Z', ...e })) });

describe('the workflow file', () => {
  it('reads the shipped workflow and writes it back the same', () => {
    const w = wf();
    expect(w.name).toBe('Dependency update');
    expect(w.nodes.map((n) => `${n.kind}:${n.id}`)).toEqual(['step:bump', 'check:installs', 'step:fix', 'check:tests', 'check:changelog', 'step:pr']);
    expect(w.nodes[2]).toMatchObject({ until: 'tests', max: 3 });
    expect(w.nodes[1]).toMatchObject({ run: 'npm ls --depth=0', show: 'never', when: 'end' });
    expect(w.notes).toContain('No new dependencies');
    const again = parseWorkflow('x', serializeWorkflow(w));
    expect(again.ok && { ...again.wf, id: w.id }).toEqual(w);
    expect(autonomy(w)).toBe('automated');
  });

  it('names what is wrong', () => {
    expect(parseWorkflow('x', 'no front')).toEqual({ ok: false, error: expect.stringContaining('front matter') });
    expect(parseWorkflow('x', '---\nnodes:\n  - foo: 1\n---\n')).toEqual({ ok: false, error: expect.stringContaining('step:, check: or gate:') });
    const w = wf();
    w.nodes[2].until = 'installs';
    expect(validate(w)).toEqual(['step "fix" repeats until "installs", which comes before it']);
    w.nodes[2].until = 'bump';
    expect(validate(w)[0]).toContain("isn't a check");
    w.nodes[2].until = null;
    w.nodes[1].run = null;
    w.nodes[0].id = 'pr';
    expect(validate(w)).toEqual(['check "installs" needs a command or the evidence to attach', '"pr" is used twice']);
  });

  it('is semi when something stops for me on success', () => {
    const w = wf();
    w.nodes[3].when = 'now';
    expect(autonomy(w)).toBe('semi');
    w.nodes[3].when = 'end';
    w.nodes.push({ ...w.nodes[0], kind: 'gate', id: 'look', text: 'the diff' });
    expect(autonomy(w)).toBe('semi');
  });
});

describe('what the agent gets', () => {
  it('one line per node, with the command that records it', () => {
    const p = compileWorkflow(wf(), ctx);
    expect(p).toContain('Run the workflow "Dependency update" for K-1.');
    expect(p).toContain('1. step `bump`: Update the dependency');
    expect(p).toContain('.work/K-1/changes.md');
    expect(p).toContain('node "C:/data/cockpit-cli.js" step K-1 bump --repo "C:/repo" "<one line: what you did>"');
    expect(p).toContain('2. check `installs`: node "C:/data/cockpit-cli.js" verify K-1 installs --repo "C:/repo"');
    expect(p).toContain("It runs `npm ls --depth=0` itself and records the result. Don't run that command in its place.");
    expect(p).toContain('Then go on to check `tests`; when it fails, come back here. At most 3 rounds.');
    expect(p).toContain('5. check `changelog`: Each breaking change');
    expect(p).toContain('--evidence "<path or one line>"; add --failed');
    expect(p).toContain('6. step `pr`: /open-pr K-1');
    expect(p).toContain('Notes:\nThe repo');
  });
});

describe('a run', () => {
  it('loops a failed check back to its step, then stops after the last round', () => {
    const w = wf();
    expect(afterCheck(w, run(), 'tests', false)).toEqual({ say: expect.stringContaining('round 1 of 3: go back to step `fix`') });
    const twice = run({ node: 'tests', kind: 'check', ok: false }, { node: 'tests', kind: 'check', ok: false });
    expect(afterCheck(w, twice, 'tests', false)).toMatchObject({ halt: 'stop' });
    expect(afterCheck(w, run(), 'installs', false)).toMatchObject({ halt: 'stop' });
    expect(afterCheck(w, run(), 'installs', true)).toEqual({ say: 'passed · go on with step `fix`.' });
    w.nodes[3].when = 'now';
    expect(afterCheck(w, run(), 'tests', true)).toMatchObject({ halt: 'pause' });
  });

  it('shows the node the agent is on, and only the checks I asked to see', () => {
    const w = wf();
    const r = run({ node: 'bump', kind: 'step' }, { node: 'installs', kind: 'check', ok: true, by: 'command' }, { node: 'fix', kind: 'step' }, { node: 'tests', kind: 'check', ok: false, code: 1, output: '1 failed' });
    const s = summarizeRun(w, r, true);
    expect(s.status).toBe('running');
    expect(s.nodes.map((n) => n.state)).toEqual(['done', 'done', 'now', 'failed', 'todo', 'todo']);
    expect(s.nodes[3].note).toBe('exit 1');
    // installs is show: never → counted only.
    expect(s.report.map((e) => [e.id, e.ok])).toEqual([
      ['tests', false],
      ['changelog', null],
    ]);
    expect(s.hidden).toEqual({ passed: 1, failed: 0, open: 0 });
    expect(s.checks).toEqual({ passed: 1, total: 3 });
  });

  it('finishes when every node is recorded; a halt waits for me', () => {
    const w = wf();
    const all = run(
      { node: 'bump', kind: 'step' },
      { node: 'installs', kind: 'check', ok: true },
      { node: 'fix', kind: 'step' },
      { node: 'tests', kind: 'check', ok: true },
      { node: 'changelog', kind: 'check', ok: true, by: 'agent', evidence: 'none' },
      { node: 'pr', kind: 'step' },
    );
    const s = summarizeRun(w, all, false);
    expect(s.status).toBe('finished');
    expect(s.checks).toEqual({ passed: 3, total: 3 });
    const stopped = run({ node: 'bump', kind: 'step' }, { node: 'installs', kind: 'check', ok: false, halt: 'stop' });
    const st = summarizeRun(w, stopped, false);
    expect(st.status).toBe('stopped');
    expect(st.halted).toEqual({ node: 'installs', kind: 'stop', text: 'check installs failed' });
    // A failure shows even when the check is set to never.
    expect(st.report[0]).toMatchObject({ id: 'installs', ok: false });
    expect(continuePrompt(w, st, 'K-1', null)).toBe('Check `installs` of "Dependency update" for K-1 failed and I want you to go on: fix the cause, then verify it again. Done so far: bump. Continue with `installs`.');
    expect(summarizeRun(w, run({ node: 'bump', kind: 'step' }), false).status).toBe('idle');
  });
});
