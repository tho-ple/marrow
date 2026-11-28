import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isInstalled, mergeHooks, mergeStatusLine, removeHooks, removeStatusLine, statusLineOwner } from './hookInstall';

async function readSettings(file: string): Promise<Record<string, unknown> | null> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    return {};
  }
  try {
    return raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    return null; // not valid JSON: leave the file alone
  }
}

/** Before the first change a backup is written next to the file. */
async function writeSettings(settingsFile: string, settings: Record<string, unknown>): Promise<void> {
  await mkdir(path.dirname(settingsFile), { recursive: true });
  try {
    await copyFile(settingsFile, `${settingsFile}.before-cockpit`, 1 /* COPYFILE_EXCL: keep the first backup */);
  } catch {
    /* no file yet, or backup exists */
  }
  await writeFile(settingsFile, JSON.stringify(settings, null, 2) + '\n', 'utf8');
}

export type InstallResult = 'installed' | 'already' | 'unreadable';

/** Registers the hook in Claude's settings.json, keeping everything already there. */
export async function installHook(settingsFile: string, command: string): Promise<InstallResult> {
  const settings = await readSettings(settingsFile);
  if (settings === null) return 'unreadable';
  if (isInstalled(settings, command)) return 'already';
  await writeSettings(settingsFile, mergeHooks(settings, command));
  return 'installed';
}

export async function uninstallHook(settingsFile: string): Promise<void> {
  const settings = await readSettings(settingsFile);
  if (!settings) return;
  await writeFile(settingsFile, JSON.stringify(removeStatusLine(removeHooks(settings)), null, 2) + '\n', 'utf8');
}

export type StatusLineResult = 'installed' | 'already' | 'other' | 'unreadable';

/** Sets Cockpit's status line (it records the plan limits) unless the user has one of their own. */
export async function installStatusLine(settingsFile: string, command: string): Promise<StatusLineResult> {
  const settings = await readSettings(settingsFile);
  if (settings === null) return 'unreadable';
  const owner = statusLineOwner(settings, command);
  if (owner === 'same') return 'already';
  if (owner === 'other') return 'other';
  await writeSettings(settingsFile, mergeStatusLine(settings, command)!);
  return 'installed';
}
