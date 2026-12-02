// Stand-in for claude in the e2e tests: no tokens, same answer every time.
// Talks to the hook like Claude Code does, and logs every prompt it gets to COCKPIT_STUB_LOG.
//   /handoff KEY          writes .work/KEY/handoff.md, then Stop
//   /write KEY FILE TEXT  writes .work/KEY/FILE with TEXT
//   /ask                  Notification (needs input)
//   -p PROMPT             prints "bug" and exits (track suggestion)
//   -p, prompt on stdin   a fenced commit message when asked for one (commit draft), else "bug"
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const all = process.argv.slice(2);
// The mode Marrow starts it in; logged, not part of the prompt.
const modeAt = all.indexOf('--permission-mode');
const startMode = modeAt >= 0 ? all[modeAt + 1] : null;
const args = modeAt >= 0 ? all.filter((_a, i) => i !== modeAt && i !== modeAt + 1) : all;
if (args[0] === '-p') {
  // Flags and their values aside (--tools ""), no prompt argument means it comes on stdin.
  if (args.length === 1 || args[1].startsWith('--')) {
    // Prompt on stdin (the commit draft): answer like Claude might, fenced, so the cleanup is exercised.
    let input = '';
    process.stdin.setEncoding('utf8');
    for await (const d of process.stdin) input += d;
    if (process.env.COCKPIT_STUB_LOG) appendFileSync(process.env.COCKPIT_STUB_LOG, JSON.stringify({ session: 'print', prompt: input, cwd: process.cwd(), ticket: null, phase: null, args, env: { DISABLE_TELEMETRY: process.env.DISABLE_TELEMETRY ?? null, CLAUDE_CODE_ENABLE_TELEMETRY: process.env.CLAUDE_CODE_ENABLE_TELEMETRY ?? null, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC ?? null } }) + '\n');
    process.stdout.write(/commit message/i.test(input) ? '```\nAdd the export button\n\nOrders can be downloaded as CSV.\n```\n' : 'bug\n');
  } else process.stdout.write('bug\n');
  process.exit(0);
}
const resumeAt = args.indexOf('--resume');
const id = resumeAt >= 0 ? args[resumeAt + 1] : randomUUID();
const firstPrompt = (resumeAt >= 0 ? args.filter((_a, i) => i !== resumeAt && i !== resumeAt + 1) : args).join(" ") || null;
const cwd = process.cwd();

function hook(event, extra = {}) {
  if (!process.env.COCKPIT_HOOK) return;
  spawnSync(process.execPath, [process.env.COCKPIT_HOOK], {
    input: JSON.stringify({ session_id: id, hook_event_name: event, cwd, transcript_path: path.join(cwd, `${id}.jsonl`), ...extra }),
    env: process.env,
  });
}

function log(prompt) {
  if (!process.env.COCKPIT_STUB_LOG) return;
  appendFileSync(
    process.env.COCKPIT_STUB_LOG,
    JSON.stringify({ session: id, prompt, cwd, ticket: process.env.COCKPIT_TICKET ?? null, phase: process.env.COCKPIT_PHASE ?? null, tab: process.env.COCKPIT_TAB ?? null, mode: startMode }) + '\n',
  );
}

function handle(prompt) {
  log(prompt);
  hook('UserPromptSubmit', { prompt });
  process.stdout.write(`\r\n\x1b[36mstub got:\x1b[0m ${prompt.replace(/\r/g, '\r\n')}\r\n`);
  const [cmd, key, file, ...rest] = prompt.trim().split(/\s+/);
  if (cmd === '/handoff' && key) {
    mkdirSync(path.join(cwd, '.work', key), { recursive: true });
    writeFileSync(path.join(cwd, '.work', key, 'handoff.md'), `# Handoff: ${key}\n\n## Done\n- stub step\n\n## Next\n- continue\n`);
  }
  if (cmd === '/write' && key && file) {
    mkdirSync(path.join(cwd, '.work', key), { recursive: true });
    writeFileSync(path.join(cwd, '.work', key, file), rest.join(' ').replace(/\\n/g, '\n') + '\n');
  }
  if (cmd === '/ask') {
    hook('Notification', { message: 'Claude needs your permission' });
    process.stdout.write('> ');
    return;
  }
  setTimeout(() => {
    hook('Stop');
    process.stdout.write('> ');
  }, 200);
}

// Like Claude Code: bracketed paste on, so a pasted multi-line prompt arrives as one.
process.stdout.write(`\x1b[?2004h\x1b[1mstub claude\x1b[0m ${resumeAt >= 0 ? `resumed ${id}` : id} in ${cwd}\r\n> `);
hook('SessionStart', { source: resumeAt >= 0 ? 'resume' : 'startup' });
if (firstPrompt) handle(firstPrompt);

let line = '';
let pasting = false;
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  let s = chunk;
  while (s.length > 0) {
    if (s.startsWith('\x1b[200~')) {
      pasting = true;
      s = s.slice(6);
      continue;
    }
    if (s.startsWith('\x1b[201~')) {
      pasting = false;
      s = s.slice(6);
      continue;
    }
    const ch = s[0];
    s = s.slice(1);
    if (ch === '\x03') {
      hook('SessionEnd', { reason: 'exit' });
      process.exit(0);
    }
    // ConPTY drops the bracketed-paste markers before they reach a Node program, so like
    // many terminals the stub treats a \r with more input in the same chunk as part of a paste.
    if (ch === '\r' && !pasting && s.length === 0) {
      const p = line;
      line = '';
      if (p.trim()) handle(p);
      else process.stdout.write('\r\n> ');
    } else if (ch === '\x7f') {
      line = line.slice(0, -1);
      process.stdout.write('\b \b');
    } else {
      line += ch === '\r' ? '\n' : ch;
      process.stdout.write(ch === '\r' ? '\r\n' : ch);
    }
  }
});
