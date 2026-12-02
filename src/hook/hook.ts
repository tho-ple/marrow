/**
 * Claude Code hook: one small Node process per event. Writes the session's status file.
 * With --statusline it is Claude's status line instead: records the plan limits and prints them.
 * Never fails: every error ends in exit 0, so a broken event can't break Claude.
 * Makes no network calls; uses only fs, path, os.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { limitsFromStatusInput, statusLineText } from '../core/limits';
import { applyHookEvent, type StatusFile } from '../core/status';

function dataDir(): string {
  if (process.env.COCKPIT_DATA) return process.env.COCKPIT_DATA;
  const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'cockpit');
}

function readJson(file: string): StatusFile | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as StatusFile;
  } catch {
    return null;
  }
}

function writeAtomic(file: string, data: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  // Windows refuses it for the moment Marrow has the file open; a lost status would stay wrong.
  for (let i = 0; ; i++) {
    try {
      return renameSync(tmp, file);
    } catch (e) {
      if (i >= 8) {
        rmSync(tmp, { force: true });
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

function run(raw: string): void {
  const input = JSON.parse(raw);
  const id = typeof input?.session_id === 'string' ? input.session_id : '';
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return;
  const live = path.join(dataDir(), 'sessions');
  const closed = path.join(live, 'closed');
  const liveFile = path.join(live, `${id}.json`);
  const closedFile = path.join(closed, `${id}.json`);

  const prev = readJson(liveFile) ?? readJson(closedFile);
  const next = applyHookEvent(prev, input, process.env, new Date().toISOString());
  if (!next) return;

  if (next.status === 'ended') {
    // Closed steps live apart, so the board never has to read them (cost grows with what's active).
    mkdirSync(closed, { recursive: true });
    writeAtomic(closedFile, next);
    rmSync(liveFile, { force: true });
  } else {
    mkdirSync(live, { recursive: true });
    writeAtomic(liveFile, next);
    rmSync(closedFile, { force: true });
  }
}

/** Status line: the limits go to rate-limits.json for Cockpit, and "5h 34% · wk 12%" to the terminal. */
function statusLine(raw: string): void {
  const limits = limitsFromStatusInput(JSON.parse(raw), new Date().toISOString());
  if (!limits) return;
  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  writeAtomic(path.join(dir, 'rate-limits.json'), limits);
  writeSync(1, statusLineText(limits)); // sync: process.exit follows right after
}

const asStatusLine = process.argv.includes('--statusline');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    if (asStatusLine) statusLine(raw);
    else run(raw);
  } catch {
    // never fail
  }
  process.exit(0);
});
process.stdin.on('error', () => process.exit(0));
