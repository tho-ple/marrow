import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import type { EditorApp } from '../shared/api';
import { which } from './ptys';

/**
 * "Open with", as in Windows: the editors found on this PC, the Windows default app, and any
 * program I pick. The setting holds my default: '' asks each time, 'system' is the Windows
 * default app, anything else is the program to start.
 */

export const SYSTEM = 'system';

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

const first = (...paths: Array<string | null | undefined>) => paths.find((p) => p && existsSync(p)) ?? null;
const local = (...p: string[]) => path.join(process.env.LOCALAPPDATA ?? '', ...p);
const programs = (...p: string[]) => path.join(process.env.ProgramFiles ?? 'C:\\Program Files', ...p);

/** A program's name for people: "rider64.exe" → "Rider". */
export function appName(cmd: string): string {
  if (cmd === SYSTEM) return 'Windows default app';
  const base = path.basename(cmd).replace(/(64)?\.(exe|cmd|bat)$/i, '');
  const known: Record<string, string> = { rider: 'Rider', code: 'Visual Studio Code', cursor: 'Cursor', 'notepad++': 'Notepad++', notepad: 'Notepad', subl: 'Sublime Text', idea: 'IntelliJ IDEA', devenv: 'Visual Studio' };
  return known[base.toLowerCase()] ?? base;
}

let found: EditorApp[] | undefined;

/** The editors on this PC (looked up once), then the Windows default app. */
export function editorApps(setting: string): EditorApp[] {
  if (!found) {
    const cmds = [
      newestRider(),
      first(which('code'), local('Programs', 'Microsoft VS Code', 'bin', 'code.cmd'), programs('Microsoft VS Code', 'bin', 'code.cmd')),
      first(which('cursor'), local('Programs', 'cursor', 'resources', 'app', 'bin', 'cursor.cmd')),
      first(which('subl'), programs('Sublime Text', 'subl.exe')),
      first(which('notepad++'), programs('Notepad++', 'notepad++.exe')),
      first(which('notepad'), path.join(process.env.SystemRoot ?? 'C:\\Windows', 'notepad.exe')),
    ].filter((c): c is string => !!c);
    found = cmds.map((cmd) => ({ cmd, name: appName(cmd) }));
  }
  const apps = [...found];
  // A program I picked myself stays on the list.
  if (setting && setting !== SYSTEM && !apps.some((a) => a.cmd.toLowerCase() === setting.toLowerCase())) apps.push({ cmd: setting, name: appName(setting) });
  apps.push({ cmd: SYSTEM, name: appName(SYSTEM) });
  return apps;
}

/** How each editor is told the line. */
export function argsFor(exe: string, file: string, line: number | null): string[] {
  const base = path.basename(exe).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  if (/^(code|cursor|code-insiders)$/.test(base)) return ['-g', line ? `${file}:${line}` : file];
  if (base === 'subl') return [line ? `${file}:${line}` : file];
  if (base === 'notepad++') return [...(line ? [`-n${line}`] : []), file];
  if (/^(rider|idea|pycharm|webstorm|goland|clion|phpstorm|rubymine)(64)?$/.test(base)) return [...(line ? ['--line', String(line)] : []), file];
  return [file];
}

/**
 * Opens a file at a line with `using` (a program, or 'system'). Nothing given: the Windows default
 * app. Returns what was used.
 */
export async function openInEditor(using: string, file: string, line: number | null, fallback: (file: string) => void): Promise<string> {
  const exe = using.trim() || SYSTEM;
  // Test runs record the call instead of starting an editor.
  const log = process.env.COCKPIT_EDITOR_LOG ?? (process.env.COCKPIT_DATA ? path.join(process.env.COCKPIT_DATA, 'editor-calls.jsonl') : null);
  if (log) {
    await appendFile(log, `${JSON.stringify({ file, line, app: exe })}\n`);
    return exe;
  }
  if (exe === SYSTEM) {
    fallback(file);
    return exe;
  }
  const args = argsFor(exe, file, line);
  const shellNeeded = /\.(cmd|bat)$/i.test(exe);
  const p = spawn(shellNeeded ? `"${exe}"` : exe, shellNeeded ? args.map((a) => `"${a}"`) : args, { detached: true, stdio: 'ignore', windowsHide: true, shell: shellNeeded });
  p.on('error', () => fallback(file));
  p.unref();
  return exe;
}
