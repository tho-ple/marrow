/**
 * What "Always allow" would save, in plain words: the SDK's permission suggestions
 * (PermissionUpdate) as the rules and the place they go to. Shown on the card before the click.
 */

export interface AlwaysRule {
  /** In words: "Allow any command that starts with “npm run build”". */
  text: string;
  /** The exact rule as it is written to the file; null for modes and folders. */
  rule: string | null;
  /** "this session only", or the file and whose it is. */
  place: string;
}

const NOUN: Record<string, string> = { Bash: 'command', PowerShell: 'command', Read: 'file read', Edit: 'file edit', Write: 'file write', WebFetch: 'page', WebSearch: 'web search' };
const MODE: Record<string, string> = {
  acceptEdits: 'Accept all file edits without asking',
  bypassPermissions: 'Stop asking for anything at all',
  dontAsk: 'Refuse everything that would ask',
  auto: 'Let Claude Code decide what to ask',
  plan: 'Plan only, change nothing',
  default: 'Ask first',
};

function place(destination: unknown, repo: string): string | null {
  switch (destination) {
    case 'session':
    case 'cliArg':
      return 'this session only';
    case 'localSettings':
      return `.claude/settings.local.json in ${repo} (only you)`;
    case 'projectSettings':
      return `.claude/settings.json in ${repo} (shared with everyone in the repo)`;
    case 'userSettings':
      return '~/.claude/settings.json (all your projects)';
    default:
      return null;
  }
}

function words(tool: string, content: string | undefined): string {
  if (!content) return /^mcp__/.test(tool) ? `every use of ${tool}` : `every ${NOUN[tool] ?? `use of ${tool}`}`;
  if (tool === 'Bash' || tool === 'PowerShell') {
    const prefix = /^(.*?)(?::\*| \*)$/s.exec(content);
    if (prefix) return `any command that starts with “${prefix[1]}”`;
    return content.includes('*') ? `any command matching “${content}”` : `exactly “${content}”`;
  }
  if (tool === 'WebFetch' && content.startsWith('domain:')) return `any page on ${content.slice(7)}`;
  return `${NOUN[tool] ?? tool}s matching ${content}`;
}

/** The rules in order; null when any of them can't be put in words: then nothing is offered. */
export function describeUpdates(updates: unknown, cwd: string): AlwaysRule[] | null {
  if (!Array.isArray(updates) || updates.length === 0) return null;
  const repo = cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
  const out: AlwaysRule[] = [];
  for (const u of updates as Array<Record<string, any> | null>) {
    const where = place(u?.destination, repo);
    if (!u || !where) return null;
    if (u.type === 'addRules' || u.type === 'replaceRules' || u.type === 'removeRules') {
      if (!Array.isArray(u.rules) || u.rules.length === 0 || !/^(allow|deny|ask)$/.test(u.behavior)) return null;
      const verb = u.behavior === 'allow' ? 'Allow' : u.behavior === 'deny' ? 'Deny' : 'Ask for';
      const lead = u.type === 'removeRules' ? `Remove the rule: ${verb.toLowerCase()}` : u.type === 'replaceRules' ? `Replace all rules with: ${verb.toLowerCase()}` : verb;
      for (const r of u.rules) {
        if (typeof r?.toolName !== 'string' || (r.ruleContent !== undefined && typeof r.ruleContent !== 'string')) return null;
        out.push({ text: `${lead} ${words(r.toolName, r.ruleContent)}`, rule: r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName, place: where });
      }
    } else if (u.type === 'setMode' && typeof u.mode === 'string') out.push({ text: MODE[u.mode] ?? `Switch to the mode ${u.mode}`, rule: null, place: where });
    else if ((u.type === 'addDirectories' || u.type === 'removeDirectories') && Array.isArray(u.directories) && u.directories.length) {
      for (const d of u.directories) out.push({ text: `${u.type === 'addDirectories' ? 'Also work in' : 'No longer work in'} ${d}`, rule: null, place: where });
    } else return null;
  }
  return out;
}
