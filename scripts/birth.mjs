import { execFileSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * `npm run birth [-- <folder>] [--name <name>] [--no-shortcuts]`: makes a marrow from this starter
 * (COCKPIT-12). It gets its own source and history, no remote, and changes itself from then on.
 *
 *   <home>/boot.cjs       picks the version to start; not part of the source
 *   <home>/source/        the marrow's own repo
 *   <home>/versions/born  the starter as it was, always startable
 *   <home>/node_modules/  what building, testing and running needs
 */
const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const value = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const home = path.resolve(args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--name') ?? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Marrow'));
const name = value('--name') ?? os.hostname();

if (existsSync(home)) {
  console.error(`${home} is already there. A marrow keeps its own source and changes, so nothing was touched.\nPick another folder: npm run birth -- <folder>`);
  process.exit(1);
}
if (!existsSync(path.join(root, 'node_modules', 'electron'))) {
  console.error('Run npm ci first.');
  process.exit(1);
}

const source = path.join(home, 'source');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });

try {
  await mkdir(home, { recursive: true });
  console.log(`Birth of “${name}” in ${home}`);

  // The starter's files as they are here, as the first commit of a history of its own (BORN-3).
  for (const f of git(root, 'ls-files', '-z').split('\0').filter(Boolean)) if (existsSync(path.join(root, f))) await cp(path.join(root, f), path.join(source, f));
  git(source, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['core.autocrlf', 'false'], ['core.safecrlf', 'false'], ['user.name', 'Marrow'], ['user.email', 'marrow@localhost'], ['commit.gpgsign', 'false']]) git(source, 'config', k, v);
  // The link to the packages, which .gitignore's `node_modules/` (a folder) may not cover.
  await writeFile(path.join(source, '.git', 'info', 'exclude'), '/node_modules\n');
  git(source, 'add', '-A');
  git(source, 'commit', '-q', '-m', `Born as ${name}`);

  // Beside the source, so "as born" starts even without it (SAFE-3).
  const packages = path.join(home, 'node_modules');
  if (flag('--link-packages')) await symlink(path.join(root, 'node_modules'), packages, 'junction');
  else {
    console.log('Copying packages…');
    // The SDK brings a Claude of its own; Marrow uses mine.
    await cp(path.join(root, 'node_modules'), packages, { recursive: true, filter: (f) => !/[\\/]@anthropic-ai[\\/]claude-agent-sdk-[^\\/]+$/.test(f) });
  }
  await symlink(packages, path.join(source, 'node_modules'), 'junction');

  console.log('Building…');
  execFileSync(process.execPath, ['build.mjs', '--out', path.join(home, 'versions', 'born')], { cwd: source, stdio: 'inherit' });
  await cp(path.join(source, 'src', 'boot', 'boot.cjs'), path.join(home, 'boot.cjs'));
  await writeFile(path.join(home, 'package.json'), JSON.stringify({ name: 'cockpit', productName: 'Marrow', main: 'boot.cjs' }, null, 2));
  await writeFile(path.join(home, 'marrow.json'), JSON.stringify({ name, born: new Date().toISOString() }, null, 2));
  await writeFile(path.join(home, 'state.json'), JSON.stringify({ current: 'born', good: 'born' }, null, 2));
} catch (e) {
  // This folder didn't exist before; half a marrow is of no use. The junctions go first, so
  // nothing behind them is touched.
  for (const link of [path.join(source, 'node_modules'), ...(flag('--link-packages') ? [path.join(home, 'node_modules')] : [])]) await rm(link, { force: true }).catch(() => {});
  await rm(home, { recursive: true, force: true }).catch(() => {});
  throw e;
}

const exe = path.join(home, 'node_modules', 'electron', 'dist', 'electron.exe');
if (!flag('--no-shortcuts') && process.platform === 'win32') {
  const q = (s) => `'${s.replaceAll("'", "''")}'`;
  const link = (label, extra) => `$s=$w.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) ${q(`${label}.lnk`)}));$s.TargetPath=${q(exe)};$s.Arguments=${q(`"${home}"${extra}`)};$s.WorkingDirectory=${q(home)};$s.IconLocation=${q(path.join(home, 'versions', 'born', 'icons', 'marrow.ico'))};$s.Save()`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$w=New-Object -ComObject WScript.Shell;${link('Marrow', '')};${link('Marrow (as born)', ' --as-born')}`], { stdio: 'inherit' });
  console.log('Start it from the Start menu: “Marrow”. “Marrow (as born)” always starts the untouched starter.');
} else console.log(`Start it: "${exe}" "${home}"`);
console.log(`Its source: ${source}`);
