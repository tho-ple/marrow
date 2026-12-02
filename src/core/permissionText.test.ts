import { describe, expect, it } from 'vitest';
import { describeUpdates } from './permissionText';

const add = (rules: unknown[], destination: string, behavior = 'allow') => ({ type: 'addRules', rules, behavior, destination });
const cwd = 'C:\\Projekte\\shop';

describe('what Always allow saves', () => {
  it('names the rule in words, exactly, and the place it goes to', () => {
    expect(describeUpdates([add([{ toolName: 'Bash', ruleContent: 'npm run build:*' }], 'localSettings')], cwd)).toEqual([
      { text: 'Allow any command that starts with “npm run build”', rule: 'Bash(npm run build:*)', place: '.claude/settings.local.json in shop (only you)' },
    ]);
    expect(describeUpdates([add([{ toolName: 'Bash', ruleContent: 'echo hi' }], 'session')], cwd)).toEqual([{ text: 'Allow exactly “echo hi”', rule: 'Bash(echo hi)', place: 'this session only' }]);
    expect(describeUpdates([add([{ toolName: 'Edit' }, { toolName: 'mcp__x__y' }], 'userSettings')], cwd)!.map((r) => [r.text, r.rule, r.place])).toEqual([
      ['Allow every file edit', 'Edit', '~/.claude/settings.json (all your projects)'],
      ['Allow every use of mcp__x__y', 'mcp__x__y', '~/.claude/settings.json (all your projects)'],
    ]);
    expect(describeUpdates([add([{ toolName: 'WebFetch', ruleContent: 'domain:a.com' }], 'projectSettings')], cwd)![0].text).toBe('Allow any page on a.com');
    expect(describeUpdates([add([{ toolName: 'Bash' }], 'session', 'deny')], cwd)![0].text).toBe('Deny every command');
  });

  it('names modes and folders', () => {
    const r = describeUpdates([{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }, { type: 'addDirectories', directories: ['D:\\x'], destination: 'session' }], cwd)!;
    expect(r.map((x) => x.text)).toEqual(['Accept all file edits without asking', 'Also work in D:\\x']);
  });

  it('offers nothing that it cannot put in words', () => {
    for (const u of [undefined, [], [{ type: 'addRules' }], [add([], 'session')], [add([{ toolName: 'Bash' }], 'elsewhere')], [add([{ toolName: 'Bash' }], 'session'), { type: 'newThing', destination: 'session' }], [null]]) expect(describeUpdates(u, cwd)).toBeNull();
  });
});
