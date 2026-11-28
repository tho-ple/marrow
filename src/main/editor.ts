import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Opens a file at a line in the editor, Rider by default. Rider's launcher hands the file to
 * the Rider that's already open (`rider64.exe --line N file`).
 */

function newestRider(): string | null {
  const roots = [process.env.ProgramFiles ?? 'C:\\Program Files', path.join(process.env.LOCALAPPDATA ?? '', 'Programs')];
  const found: string[] = [];
  for (const root of roots) {
    const jb = path.join(root, 'JetBrains');
    for (const base of [jb, root]) {
      let names: string[] = [];
      try {
        names = readdirSync(base);
      } catch {
        continue;
      }
      for (const n of names) {
        if (!/rider/i.test(n)) continue;
        const exe = path.join(base, n, 'bin', 'rider64.exe');
        if (existsSync(exe)) found.push(exe);
      }
    }
  }
  // Toolbox installs keep a launcher script on its own.
  const toolbox = path.join(process.env.LOCALAPPDATA ?? '', 'JetBrains', 'Toolbox', 'scripts', 'rider.cmd');
  if (existsSync(toolbox)) found.push(toolbox);
  found.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  return found[0] ?? null;
}

let cached: string | null | undefined;

/** The editor command: my setting, else the newest Rider found. */
export function editorCommand(setting: string): string | null {
  if (setting.trim()) return setting.trim();
  if (cached === undefined) cached = newestRider();
  return cached;
}

export async function openInEditor(setting: string, file: string, line: number | null, fallback: (file: string) => void): Promise<string | null> {
  // Test runs record the call instead of starting an editor.
  const log = process.env.COCKPIT_EDITOR_LOG ?? (process.env.COCKPIT_DATA ? path.join(process.env.COCKPIT_DATA, 'editor-calls.jsonl') : null);
  if (log) {
    await appendFile(log, `${JSON.stringify({ file, line })}\n`);
    return 'test';
  }
  const exe = editorCommand(setting);
  if (!exe) {
    fallback(file);
    return null;
  }
  const isCode = /\b(code|cursor)(\.cmd|\.exe)?$/i.test(exe);
  const args = isCode ? ['-g', line ? `${file}:${line}` : file] : [...(line ? ['--line', String(line)] : []), file];
  const shellNeeded = /\.(cmd|bat)$/i.test(exe);
  const p = spawn(shellNeeded ? `"${exe}"` : exe, shellNeeded ? args.map((a) => `"${a}"`) : args, { detached: true, stdio: 'ignore', windowsHide: true, shell: shellNeeded });
  p.on('error', () => fallback(file));
  p.unref();
  return exe;
}
