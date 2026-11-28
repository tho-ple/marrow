/**
 * Runs a phase's `auto:` check (workflow.yaml). `cockpit <cmd> …` is Cockpit's own CLI, run
 * in-process with the work item key appended; anything else is a shell command in the repo with
 * COCKPIT_TICKET set. Exit 0 passes the phase.
 */
import { exec } from 'node:child_process';
import { runCli } from '../cli/cli';
import type { AutoRunner } from './store';

export function autoRunner(timeoutMs = 30_000): AutoRunner {
  return async (command, repo, key) => {
    const own = /^cockpit\s+(.+)$/.exec(command.trim());
    if (own) {
      const [cmd, ...rest] = own[1].split(/\s+/);
      const r = await runCli([cmd, key, ...rest, '--repo', repo], repo);
      return { pass: r.code === 0, note: r.out };
    }
    return new Promise((resolve) => {
      exec(
        command.replace(/\{KEY\}/g, key),
        { cwd: repo, timeout: timeoutMs, windowsHide: true, env: { ...process.env, COCKPIT_TICKET: key } },
        (error, stdout, stderr) => {
          const out = String(stdout).trim() || String(stderr).trim();
          resolve({ pass: !error, note: out || (error ? `exit ${error.code ?? '?'}` : 'passed') });
        },
      );
    });
  };
}
