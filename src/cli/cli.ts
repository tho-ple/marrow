/**
 * `cockpit-cli`: the few deterministic steps an agent needs (context, log, the spec check), so
 * Claude spends tokens only on judgement. Built to `cockpit-cli.js`, copied to Cockpit's data
 * folder on start; agents call
 *   node "$APPDATA/cockpit/cockpit-cli.js" <command> <KEY> …
 * Plain Node: fs, path, child_process.
 */
import { exec, execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkSpec, type CheckResult } from '../core/checks';
import { normalizePhase } from '../core/flow';
import { appendLog, logLine, parseTask } from '../core/task';
import { afterCheck, parseRun, parseWorkflow, RUN_FILE, WF_FILE, type RunEvent, type RunFile, type Workflow } from '../core/workflow';

export interface CliResult {
  code: number;
  out: string;
}

const USAGE = `cockpit-cli <command> <KEY> [args]   (run in the repo, or pass --repo <path>)

  context <KEY>              task.md front, files, git state, drift since handoff.md, last log lines
  log <KEY> <text…>          append "YYYY-MM-DD HH:MM · <text>" to the task.md log
  check <KEY> spec           check spec.md: budget, IDs, "Done when:", the acceptance-criteria map.
                             Exit 1 = problems listed

  A workflow run (.work/<KEY>/workflow.md) records each node; Cockpit shows me only these:
  step <KEY> <id> <text…>    a step is done: one line on what you did
  verify <KEY> <id> [--evidence "<path or line>"] [--failed]
                             a check: runs its command here and records exit code and output.
                             Prints what comes next. Exit 1 = failed
  gate <KEY> <id>            a gate is reached: end your turn, I continue you`;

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

    case 'step':
    case 'verify':
    case 'gate':
      return recordNode(cmd, dir, key, rest, cwd, now);

    default:
      return { code: 2, out: `unknown command "${cmd}". ${USAGE}` };
  }
}

/** Tail of a command's output: enough to see why it failed, small enough for run.json. */
const tail = (s: string) => {
  const lines = s.replace(/\r\n/g, '\n').trimEnd().split('\n');
  return lines.slice(-40).join('\n').slice(-4000);
};

function shell(command: string, cwd: string): Promise<{ code: number | null; output: string; ms: number }> {
  const t0 = Date.now();
  return new Promise((resolve) =>
    exec(command, { cwd, windowsHide: true, timeout: 20 * 60_000, maxBuffer: 64 * 1024 * 1024 }, (e, out, err) =>
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, output: tail(`${out}${err ? `\n${err}` : ''}`), ms: Date.now() - t0 }),
    ),
  );
}

async function recordNode(cmd: 'step' | 'verify' | 'gate', dir: string, key: string, rest: string[], cwd: string, now: () => Date): Promise<CliResult> {
  const args = [...rest];
  const evidence = flag(args, '--evidence');
  const failed = args.includes('--failed');
  const [id, ...words] = args.filter((a) => a !== '--failed');
  if (!id) return { code: 2, out: `${cmd} needs the node id` };
  const parsed = parseWorkflow('run', (await read(path.join(dir, WF_FILE))) ?? '');
  if (!parsed.ok) return { code: 2, out: `no workflow run for ${key}: .work/${key}/${WF_FILE} ${parsed.error}` };
  const wf: Workflow = parsed.wf;
  const node = wf.nodes.find((n) => n.id === id);
  const want = cmd === 'verify' ? 'check' : cmd;
  if (!node || node.kind !== want) {
    const ids = wf.nodes.filter((n) => n.kind === want).map((n) => n.id);
    return { code: 2, out: `"${id}" is no ${want} of "${wf.name}". Its ${want}s: ${ids.join(', ') || 'none'}` };
  }
  const runFile = path.join(dir, RUN_FILE);
  const run: RunFile = parseRun(await read(runFile)) ?? { workflow: wf.id, name: wf.name, started: now().toISOString(), events: [] };
  const at = now().toISOString();
  let ev: RunEvent;
  let say: string;
  let code = 0;
  if (cmd === 'step') {
    ev = { at, node: id, kind: 'step', summary: words.join(' ').trim() || undefined };
    const next = wf.nodes[wf.nodes.indexOf(node) + 1];
    say = `recorded · go on${next ? ` with ${next.kind} \`${next.id}\`` : ': that was the last node'}.`;
  } else if (cmd === 'gate') {
    ev = { at, node: id, kind: 'gate', halt: 'gate' };
    say = 'recorded · STOP: end your turn now. I continue you when I have looked.';
  } else {
    let ok: boolean;
    if (node.run) {
      const command = node.run.replace(/\{KEY\}/g, key);
      const r = await shell(command, cwd);
      // The exit code decides; the agent's word doesn't override it.
      ok = r.code === 0;
      ev = { at, node: id, kind: 'check', ok, by: 'command', command, code: r.code, output: r.output, ms: r.ms, evidence };
    } else {
      if (!evidence) return { code: 2, out: `check ${id} has no command: attach what it asks for with --evidence "<path or one line>"` };
      ok = !failed;
      ev = { at, node: id, kind: 'check', ok, by: 'agent', evidence };
    }
    const next = afterCheck(wf, run, id, ok);
    if (next.halt) ev.halt = next.halt;
    say = `${ok ? 'ok' : 'failed'} · ${id}${ev.code !== undefined ? ` · exit ${ev.code ?? '?'}` : ''} · ${next.say}`;
    if (!ok) code = 1;
    if (!ok && ev.output) say += `\n--- output (end) ---\n${ev.output}`;
  }
  run.events.push(ev);
  await writeFile(runFile, JSON.stringify(run, null, 2), 'utf8');
  return { code, out: say };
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
