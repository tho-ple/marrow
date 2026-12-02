import { describe, expect, it } from 'vitest';
import { checkCommands, commandsHash, needsApproval, parsePins } from './checkPins';
import { DEFAULT_WORKFLOW, parseSnapshot, parseWorkflow, snapshotText, workflowHeadline, workflowStatus, type Workflow } from './workflows';

const wf = (): Workflow => {
  const r = parseWorkflow(DEFAULT_WORKFLOW);
  if (!r.ok) throw new Error(r.error);
  return r.wf;
};
const cmds = [
  { id: 'types', run: 'npm run typecheck' },
  { id: 'tests', run: 'npm test' },
];

describe('SAFE-1: pinned check commands', () => {
  it('pins the commands of the checks, and they survive the snapshot unchanged', () => {
    expect(checkCommands(wf())).toEqual(cmds);
    const tricky = wf();
    tricky.nodes[3].run = 'node -e "console.log(\'a: b # c\')" && echo "✓"';
    const back = parseSnapshot(snapshotText(tricky, 'K-1'));
    expect(back.ok && commandsHash(checkCommands(back.wf))).toBe(commandsHash(checkCommands(tricky)));
  });

  it('runs what is pinned; asks for anything else, and says what changed', () => {
    expect(needsApproval(cmds, cmds)).toBeNull();
    expect(needsApproval(undefined, [])).toBeNull();
    expect(needsApproval(undefined, cmds)).toMatchObject({ why: 'new', changes: [{ id: 'types', old: null, now: 'npm run typecheck' }, { id: 'tests' }] });
    const changed = [cmds[0], { id: 'tests', run: 'npm test & calc.exe' }];
    expect(needsApproval(cmds, changed)).toEqual({
      why: 'changed',
      changes: [
        { id: 'types', old: 'npm run typecheck', now: 'npm run typecheck' },
        { id: 'tests', old: 'npm test', now: 'npm test & calc.exe' },
      ],
      hash: commandsHash(changed),
    });
    // Taken out, added, moved to another id or reordered: each is a change.
    expect(needsApproval(cmds, [])!.changes.map((c) => c.now)).toEqual([null, null]);
    expect(needsApproval([], cmds)!.why).toBe('changed');
    expect(needsApproval(cmds, [cmds[0], { id: 'tests2', run: 'npm test' }])!.changes.map((c) => c.id)).toEqual(['types', 'tests2', 'tests']);
    expect(needsApproval(cmds, [cmds[1], cmds[0]])).not.toBeNull();
    expect(needsApproval(cmds, [cmds[0], { id: 'tests', run: 'npm test ' }])).not.toBeNull();
  });

  it('a hash stands for exactly one list', () => {
    expect(commandsHash([{ id: 'a', run: 'b c' }])).not.toBe(commandsHash([{ id: 'a b', run: 'c' }]));
    expect(commandsHash(cmds)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a broken pins file pins nothing', () => {
    for (const t of [null, '', 'x', '[]', '{"a":1}', '{"a":[{"id":1}]}']) expect(Object.keys(parsePins(t))).toEqual([]);
    expect(parsePins(JSON.stringify({ a: cmds, b: 'x' }))).toEqual({ a: cmds });
  });

  it('the headline waits for me instead of saying it verifies, whatever an old result said', () => {
    const run = new Map(wf().nodes.map((n) => [n.id, { mark: 'done' as const, text: '' }]));
    const s = workflowStatus({ wf: wf(), run, verified: null, runChangedAt: null, evidence: [], working: false });
    expect(workflowHeadline(s, false).text).toBe('Verifying the checks…');
    expect(workflowHeadline(s, false, 'changed')).toEqual({ tone: 'you', text: 'Checks changed: they wait for your approval' });
    expect(workflowHeadline(s, false, 'new')).toEqual({ tone: 'you', text: 'Checks wait for your approval' });
    expect(workflowHeadline(s, true, 'changed').tone).toBe('busy');
  });
});
