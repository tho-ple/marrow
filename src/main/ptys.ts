import { existsSync } from 'node:fs';
import path from 'node:path';
import * as pty from 'node-pty';
import { quietEnv } from '../core/privacy';

export interface Pty {
  tab: string;
  kind: 'claude' | 'shell';
  cwd: string;
  item: string | null;
  title: string;
  proc: pty.IPty;
  alive: boolean;
  /** Prompt to paste once Claude is ready. */
  pending: string | null;
  /** "Hand off" was sent: close the tab after the next Stop. */
}

/** Finds an executable on PATH the way cmd does (PATHEXT). */
export function which(name: string): string | null {
  const exts = path.extname(name) ? [''] : (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';');
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const ext of exts) {
      const p = path.join(dir, name + ext.toLowerCase());
      if (dir && existsSync(p)) return p;
    }
  }
  return null;
}

/** How to start claude: the real one, or the stub tests set in COCKPIT_CLAUDE. */
export function claudeCommand(): { file: string; pre: string[] } {
  const stub = process.env.COCKPIT_CLAUDE;
  if (stub) return /\.(c|m)?js$/i.test(stub) ? { file: which('node') ?? 'node', pre: [stub] } : { file: stub, pre: [] };
  return { file: which('claude') ?? 'claude.exe', pre: [] };
}

export function shellCommand(): string {
  return which('pwsh') ?? which('powershell') ?? 'powershell.exe';
}

const BRACKET_START = '\x1b[200~';
const BRACKET_END = '\x1b[201~';

/** Pastes text as one block (bracketed paste) and submits it, so newlines don't submit early. */
export function pasteAndSubmit(p: Pty, text: string): void {
  p.proc.write(BRACKET_START + text.replace(/\r?\n/g, '\r') + BRACKET_END);
  setTimeout(() => p.alive && p.proc.write('\r'), 150);
}

let counter = 0;
export const newTabId = () => `t${Date.now().toString(36)}${(counter++).toString(36)}`;

export function spawnPty(o: {
  kind: 'claude' | 'shell';
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  item: string | null;
  title: string;
  onData: (d: string) => void;
  onExit: (code: number) => void;
}): Pty {
  const tab = o.env.COCKPIT_TAB ?? newTabId();
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_')) env[k] = v;
  Object.assign(env, o.env, { COCKPIT_TAB: tab, TERM_PROGRAM: 'cockpit' });
  const cwd = existsSync(o.cwd) ? o.cwd : process.env.USERPROFILE ?? process.cwd();
  // PRIV-1: a Claude terminal gets the same opt-outs as a chat; a shell stays as I set it up.
  const proc = pty.spawn(o.file, o.args, { name: 'xterm-256color', cols: 120, rows: 32, cwd, env: o.kind === 'claude' ? quietEnv(env) : env, useConpty: true });
  const p: Pty = { tab, kind: o.kind, cwd, item: o.item, title: o.title, proc, alive: true, pending: null };
  proc.onData(o.onData);
  proc.onExit(({ exitCode }) => {
    p.alive = false;
    o.onExit(exitCode);
  });
  return p;
}
