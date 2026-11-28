/**
 * `cockpit-cli`: the few deterministic steps an agent needs (context, log, the spec check), so
 * Claude spends tokens only on judgement. Built to `cockpit-cli.js`, copied to Cockpit's data
 * folder on start; agents call
 *   node "$APPDATA/cockpit/cockpit-cli.js" <command> <KEY> …
 * Plain Node: fs, path, child_process.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkSpec, type CheckResult } from '../core/checks';
import { normalizePhase } from '../core/flow';
import { appendLog, logLine, parseTask } from '../core/task';

export interface CliResult {
  code: number;
  out: string;
}

const USAGE = `cockpit-cli <command> <KEY> [args]   (run in the repo, or pass --repo <path>)

  context <KEY>              task.md front, files, git state, drift since handoff.md, last log lines
  log <KEY> <text…>          append "YYYY-MM-DD HH:MM · <text>" to the task.md log
  check <KEY> spec           check spec.md: budget, IDs, "Done when:", the acceptance-criteria map.
                             Exit 1 = problems listed`;

function git(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) =>
    execFile('git', args, { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (e, out) => resolve(e ? null : String(out).trimEnd())),
  );
}

const read = (f: string) => readFile(f, 'utf8').catch(() => null);

/** The repo that holds `.work/<KEY>`: --repo, or the nearest folder up from cwd. */
function findRepo(cwd: string, key: string, given?: string): string | null {
  if (given) return existsSync(path.join(given, '.work', key)) ? given : null;
  let dir = path.resolve(cwd);
  for (;;) {
    if (existsSync(path.join(dir, '.work', key))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}

const report = (r: CheckResult): CliResult => ({
  code: r.ok ? 0 : 1,
  out: [`${r.ok ? 'ok' : 'problems'} · ${r.summary}`, ...r.problems.map((p) => `- ${p}`)].join('\n'),
});


export async function runCli(argv: string[], cwd: string, now: () => Date = () => new Date()): Promise<CliResult> {
  const args = [...argv];
  const repoArg = flag(args, '--repo');
  const [cmd, key, ...rest] = args;
  if (!cmd || cmd === 'help' || cmd === '--help' || !key) return { code: cmd ? 2 : 0, out: USAGE };
  const repo = findRepo(cwd, key, repoArg);
  if (!repo) return { code: 2, out: `no .work/${key} in ${repoArg ?? cwd} or above` };
  const dir = path.join(repo, '.work', key);
  const taskFile = path.join(dir, 'task.md');

  switch (cmd) {
    case 'log': {
      const text = rest.join(' ').trim();
      if (!text) return { code: 2, out: 'log needs a text, e.g. "spec · draft written · waiting for my ok"' };
      const md = await read(taskFile);
      if (md === null) return { code: 2, out: `no ${taskFile}` };
      const line = logLine(now(), text);
      await writeFile(taskFile, appendLog(md, line), 'utf8');
      return { code: 0, out: `logged: ${line}` };
    }

    case 'context':
      return { code: 0, out: await context(repo, dir, key) };

    case 'check': {
      const doc = (rest[0] ?? '').replace(/\.md$/i, '').toLowerCase();
      if (doc !== 'spec') return { code: 2, out: `only the spec is checked: check ${key} spec` };
      const spec = await read(path.join(dir, 'spec.md'));
      if (!spec) return { code: 1, out: 'problems · no spec.md' };
      return report(checkSpec(spec, (await read(path.join(dir, 'ticket.md'))) ?? ''));
    }

    default:
      return { code: 2, out: `unknown command "${cmd}". ${USAGE}` };
  }
}

async function context(repo: string, dir: string, key: string): Promise<string> {
  const out: string[] = [];
  const md = (await read(path.join(dir, 'task.md'))) ?? '';
  const { front, log } = parseTask(md);
  const files = (await readdir(dir).catch(() => [] as string[])).sort();
  out.push(`item ${key} · phase ${normalizePhase(front.phase)} · branch ${front.branch || '?'} (base ${front.base || '?'})`);
  out.push(`folder .work/${key}: ${files.join(' ') || '(empty)'}`);

  const branch = await git(repo, ['symbolic-ref', '--short', 'HEAD']);
  if (branch === null && (await git(repo, ['rev-parse', '--git-dir'])) === null) {
    out.push('git: not a git repo');
  } else {
    const sha = (await git(repo, ['rev-parse', '--short', 'HEAD'])) ?? '(no commits)';
    const remote = (await git(repo, ['remote'])) || '';
    const status = ((await git(repo, ['status', '--short'])) ?? '').split('\n').filter(Boolean);
    const base = front.base || 'main';
    const flags = [
      `on ${branch ?? 'detached HEAD'} @ ${sha}`,
      front.branch ? `task branch ${front.branch} ${branch === front.branch ? '✓' : '✗ DIFFERENT'}` : null,
      branch && branch === base ? 'ON BASE' : null,
      `remote: ${remote ? remote.split('\n').join(', ') : 'none'}`,
      status.length ? `${status.length} uncommitted` : 'clean',
    ].filter(Boolean);
    out.push(`git: ${flags.join(' · ')}`);
    if (status.length) out.push(...status.slice(0, 30).map((s) => `  ${s}`), ...(status.length > 30 ? [`  … ${status.length - 30} more`] : []));
    const ahead = await git(repo, ['log', '--oneline', `${base}..HEAD`]);
    if (ahead !== null && branch !== base) {
      const commits = ahead.split('\n').filter(Boolean);
      out.push(`commits on branch vs ${base}: ${commits.length}`, ...commits.slice(0, 10).map((c) => `  ${c}`));
      const stat = await git(repo, ['diff', '--shortstat', `${base}...HEAD`]);
      if (stat) out.push(`diff vs ${base}: ${stat.trim()}`);
    } else {
      const recent = await git(repo, ['log', '--oneline', '-5']);
      if (recent) out.push('last commits:', ...recent.split('\n').map((c) => `  ${c}`));
    }
    const wip = await git(repo, ['diff', '--shortstat', 'HEAD']);
    if (wip) out.push(`uncommitted: ${wip.trim()}`);

    const handoff = await read(path.join(dir, 'handoff.md'));
    if (handoff) {
      const m = /branch `([^`]+)` @ `([0-9a-f]+)`/.exec(handoff);
      if (!m) out.push('handoff.md: no "branch `x` @ `sha`" line');
      else {
        const since = await git(repo, ['log', '--oneline', `${m[2]}..HEAD`]);
        const drift = [
          branch !== m[1] ? `branch was ${m[1]}, now ${branch}` : null,
          since === null ? `sha ${m[2]} not found` : since ? `${since.split('\n').length} commits since` : null,
        ].filter(Boolean);
        out.push(`handoff.md: ${m[1]} @ ${m[2]} · ${drift.length ? 'DRIFT: ' + drift.join(', ') : 'no drift'}`);
      }
    }
  }
  if (log.length) out.push('last log:', ...log.slice(-3).map((l) => `  - ${l.text.split('\n')[0]}`));
  return out.join('\n');
}
