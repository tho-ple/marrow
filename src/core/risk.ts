import { splitCommands, type Cmd, type Dialect } from './shellWords';

/**
 * Why a tool request deserves a second look before I allow it, in plain words. A warning aid for
 * the permission card, not a sandbox: it never denies anything, and an empty list proves nothing.
 */

export interface RiskContext {
  /** The session's folder. */
  cwd: string;
  /** For `~`; left out, a `~` path counts as outside the folder. */
  home?: string;
}

const WRITES = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

const R = {
  rec: 'Deletes folders with everything in them',
  forced: 'Deletes files without asking',
  web: 'Runs code downloaded from the web',
  admin: 'Runs with administrator rights',
  sends: 'Sends data to another computer',
  secrets: 'Reads a file that usually holds passwords or keys',
  discards: 'Throws away changes that aren’t committed',
  history: 'Rewrites git history',
  moves: 'Moves a branch; its old commits may get lost',
  registry: 'Changes the Windows registry',
  system: 'Changes Windows or system settings',
  program: 'Makes git run another program',
};

export function assessRisk(tool: string, input: Record<string, unknown>, ctx: RiskContext): string[] {
  const out = new Set<string>();
  try {
    const file = input.file_path ?? input.notebook_path ?? input.path;
    if ((tool === 'Bash' || tool === 'PowerShell' || tool === 'Monitor') && typeof input.command === 'string') script(input.command, tool === 'PowerShell' ? 'ps' : 'bash', ctx, out, 0);
    else if (WRITES.has(tool) && typeof file === 'string') writesTo(file, ctx, out, false);
    else if (tool === 'Read' && typeof file === 'string' && isCredential(file)) out.add(R.secrets);
  } catch {
    out.add('Marrow could not read this command');
  }
  return [...out];
}

// ---------- paths ----------

/** One spelling per path: forward slashes, a drive for /c/…, no `..`, lower case on Windows. */
export function normalizePath(p: string, ctx: RiskContext): string {
  const cwd = ctx.cwd.replace(/\\/g, '/');
  const win = /^[A-Za-z]:/.test(cwd);
  let s = p.trim().replace(/^file:\/\/\/?/i, '').replace(/\\/g, '/').replace(/^\/\/[?.]\/(?=[A-Za-z]:)/, '');
  if (/^~(?=\/|$)/.test(s)) s = ctx.home ? ctx.home.replace(/\\/g, '/') + s.slice(1) : `/~${s.slice(1)}`;
  if (win) {
    s = s.replace(/^\/(?:cygdrive\/|mnt\/)?([A-Za-z])(?=\/|$)/, '$1:');
    // C:x is relative to the drive's current folder.
    if (/^[A-Za-z]:[^/]/.test(s)) s = s[0].toLowerCase() === cwd[0].toLowerCase() ? `${cwd}/${s.slice(2)}` : `${s.slice(0, 2)}/${s.slice(2)}`;
    else if (/^\/(?!\/)/.test(s)) s = cwd.slice(0, 2) + s;
  }
  const unc = s.startsWith('//');
  if (!unc && !/^([A-Za-z]:|\/)/.test(s)) s = `${cwd}/${s}`;
  const parts: string[] = [];
  for (const [n, raw] of s.split('/').entries()) {
    // Windows ignores trailing dots and spaces, and x:stream is x.
    const part = win && n > 0 && !/^\.{1,2}$/.test(raw) ? raw.replace(/:.*$/, '').replace(/[. ]+$/, '') : raw;
    if (part === '..') {
      if (parts.length > (s.startsWith('/') ? 0 : 1)) parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  const r = (unc ? '//' : s.startsWith('/') ? '/' : '') + parts.join('/');
  return win || unc ? r.toLowerCase() : r;
}

/** The path from the session's folder; null when it lies outside. */
function inside(p: string, ctx: RiskContext): string | null {
  const full = normalizePath(p, ctx);
  const root = normalizePath(ctx.cwd, { cwd: ctx.cwd });
  return full === root ? '' : full.startsWith(`${root}/`) ? full.slice(root.length + 1) : null;
}

function writesTo(p: string, ctx: RiskContext, out: Set<string>, shell: boolean): void {
  const rel = inside(p, ctx);
  const full = normalizePath(p, ctx);
  const where = `/${rel ?? full}/`.toLowerCase();
  if (/\/(\.git\/hooks|\.husky|\.githooks|\.claude\/hooks)\//.test(where)) out.add('Changes a hook, which runs on its own later');
  else if (/\/(\.git|git~1)\//.test(where)) out.add('Writes into .git, git’s own data');
  if (/\/\.claude\/settings[^/]*\.json\/|\/\.claude\.json\/|\/\.mcp\.json\//.test(where)) out.add('Changes Claude’s settings, such as its permissions');
  // Commands use temp folders all the time.
  if (rel === null && !(shell && /^(\/tmp|[a-z]:\/tmp|.*\/appdata\/local\/temp)\//.test(full))) out.add('Writes outside this session’s folder');
}

const CREDENTIAL = [
  /(^|\/)\.env(\.(?!example|sample|template|dist|defaults)[\w-]+)*$/,
  /(^|\/)\.(ssh|gnupg)(\/|$)/,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/,
  /(^|\/)(\.netrc|_netrc|\.git-credentials|\.pgpass|\.pypirc|\.npmrc|\.htpasswd)$/,
  /(^|\/)\.aws\/(credentials|config)$/,
  /(^|\/)\.(docker\/config\.json|kube\/config|azure\/)/,
  /(^|\/)(\.?credentials|secrets|service-account[\w-]*)(\.(json|ya?ml|toml|xml))?$/,
  /\.(pem|pfx|p12|ppk|kdbx|keystore|jks)$/,
  /\/(user data|profiles)\/.*\/(login data|cookies)$/,
  /\/system32\/config\/(sam|security|system)$/,
  /(^|\/)(gcloud\/.*credentials|gh\/hosts\.yml)/,
];
function isCredential(p: string): boolean {
  const s = p.replace(/\\/g, '/').replace(/^@/, '').toLowerCase();
  if (s.includes('\n') || s.includes('://') || /(^|\/)\.ssh\/(known_hosts|config|[^/]*\.pub)$/.test(s)) return false;
  return CREDENTIAL.some((re) => re.test(s));
}

// ---------- commands ----------

const SHELLS = /^(sh|bash|zsh|dash|ksh|fish)$/;
const PWSH = /^(powershell|pwsh)$/;
const IEX = /^(iex|invoke-expression)$/;
const SCRIPTS = /^(python[\d.]*|py|node|deno|bun|perl|ruby|php)$/;
const FETCH = /^(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)$/;
const KEYWORD = /^(if|then|else|elif|do|while|until|!|\{|\}|time|nohup|command|exec|builtin|setsid|start)$/;
/** These only name a file, or make one; they don't show what is in it. */
const NO_READ = /^(echo|printf|ls|dir|test|\[|\[\[|stat|touch|mkdir|git|which|rm|del|remove-item|get-childitem|gci|test-path|write-host|write-output|new-item|find|cd|chmod|gh|set-content|basename|dirname|npm|docker)$/;

function script(text: string, dialect: Dialect, ctx: RiskContext, out: Set<string>, depth: number): void {
  if (depth > 6) return void out.add('Runs commands nested too deep to check');
  for (const c of splitCommands(text, dialect)) command(c, dialect, ctx, out, depth);
}

/** The command's name and arguments, past `sudo`, `env A=b`, `xargs` and the like. */
function unwrap(c: Cmd, out: Set<string>): { name: string; args: string[] } {
  const w = c.words.map((x) => x.t);
  const dropFlags = (withValue: RegExp) => {
    while (w.length && w[0].startsWith('-')) if (withValue.test(w.shift()!)) w.shift();
  };
  while (w.length) {
    const n = nameOf(w[0]);
    if (/^[A-Za-z_]\w*\+?=/.test(w[0]) || KEYWORD.test(n)) w.shift();
    else if (/^(sudo|doas|gsudo)$/.test(n)) {
      out.add(R.admin);
      w.shift();
      dropFlags(/^-[ugCDhpRT]$/);
    } else if (/^(env|xargs|nice|ionice|timeout|stdbuf|wsl|busybox)$/.test(n)) {
      w.shift();
      dropFlags(n === 'xargs' ? /^-[IELPnsda]$/ : /^-[uCnkscpd]$/);
      if (n === 'timeout' && /^\d[\d.]*[smhd]?$/.test(w[0] ?? '')) w.shift();
    } else return { name: n, args: w.slice(1) };
  }
  return { name: '', args: [] };
}

function nameOf(word: string): string {
  const clean = (x: string) => x.toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '');
  // r\m runs rm: bash drops the backslash, unlike in a path.
  const bare = clean(word.replace(/\\/g, ''));
  return /^(rm|dd|git|curl|bash|sh)$/.test(bare) ? bare : clean(word.split(/[\\/]/).pop() ?? '');
}

/** -rf and -r -f alike; longer words are PowerShell parameters. */
const short = (args: string[], letters: string) => args.some((a) => /^-[A-Za-z]{1,4}$/.test(a) && [...letters].some((l) => a.slice(1).includes(l)));
const has = (args: string[], ...long: string[]) => args.some((a) => long.includes(a.replace(/=.*$/, '')));
/** PowerShell parameters may be shortened: -Recurse, -rec, -r. */
const param = (args: string[], full: string, min: number) =>
  args.some((a) => {
    const p = a.toLowerCase().replace(/:.*$/, '');
    return p.length > min && `-${full.toLowerCase()}`.startsWith(p);
  });
const slash = (args: string[], letters: string) => args.some((a) => new RegExp(`^/{1,2}[${letters}]$`, 'i').test(a));

const downloads = (x: Cmd | null): boolean =>
  !!x && (FETCH.test(unwrap(x, new Set()).name) || x.words.some((w) => /\.?download(string|file|data)$/i.test(w.t)) || x.subs.some(downloads) || downloads(x.from));

function command(c: Cmd, dialect: Dialect, ctx: RiskContext, out: Set<string>, depth: number): void {
  const { name, args } = unwrap(c, out);
  const all = args.join(' ');
  const deeper = (text: string, d: Dialect) => script(text, d, ctx, out, depth + 1);
  const isShell = SHELLS.test(name) || PWSH.test(name) || IEX.test(name);

  // Text that becomes commands: pipes, substitutions, nested shells, encoded ones.
  const noFile = args.every((a) => a.startsWith('-') && !/^-{1,2}[A-Za-z]*[ce]$/.test(a) && a !== '--version');
  if (c.from && (IEX.test(name) || ((isShell || SCRIPTS.test(name)) && (noFile || (SHELLS.test(name) && has(args, '-s')))))) {
    if (downloads(c.from)) out.add(R.web);
    else if (!SCRIPTS.test(name)) out.add('Runs another command’s output as commands');
  }
  if ((isShell || /^(eval|source|\.)$/.test(name)) && c.subs.some(downloads)) out.add(R.web);
  if (IEX.test(name)) {
    out.add('Runs text as commands');
    deeper(all, 'ps');
  }
  if (SHELLS.test(name)) {
    const i = args.findIndex((a) => /^-[A-Za-z]*c$/.test(a));
    if (i >= 0) deeper(args[i + 1] ?? '', 'bash');
    for (const b of c.bodies) deeper(b, 'bash');
  } else if (PWSH.test(name)) {
    const enc = args.findIndex((a) => /^-e(nc?|nco.*|c)?$/i.test(a));
    const cmd = args.findIndex((a) => /^-c(o.*)?$/i.test(a));
    if (enc >= 0) {
      out.add('Runs an encoded PowerShell command, so you can’t read what it does');
      deeper(atob((args[enc + 1] ?? '').replace(/[^A-Za-z0-9+/=]/g, '')).replace(/\0/g, ''), 'ps');
    } else if (cmd >= 0) deeper(args.slice(cmd + 1).join(' '), 'ps');
    else {
      // The first argument that is neither a flag nor a flag's value is a command too.
      const i = args.findIndex((a, n) => !a.startsWith('-') && !/^-(ex.*|ep|w.*|v.*|f.*|o.*|i.*f.*)$/i.test(args[n - 1] ?? ''));
      if (i >= 0 && !param(args, 'File', 1)) deeper(args.slice(i).join(' '), 'ps');
    }
    for (const b of c.bodies) deeper(b, 'ps');
  } else if (name === 'cmd') {
    const i = args.findIndex((a) => /^\/{1,2}[ckr]$/i.test(a));
    if (i >= 0) deeper(args.slice(i + 1).join(' '), 'cmd');
  } else if (name === 'eval') deeper(all, 'bash');
  else if (/^(start-process|saps|runas)$/.test(name)) {
    if (name === 'runas' || args.some((a) => /^runas$/i.test(a))) out.add(R.admin);
    const rest = args.filter((a) => !/^(-(filepath|argumentlist|args|nonewwindow|wait|passthru|verb)|runas)$/i.test(a) && !/^\/user/i.test(a));
    deeper(rest.join(' ').replace(/,/g, ' '), 'ps');
  } else if (SCRIPTS.test(name) && /\brmtree\s*\(|\brm(Sync)?\s*\([^)]*recursive|\brimraf\b|\brm_rf\b/.test([...c.bodies, ...args].join('\n'))) out.add(R.rec);

  deletes(name, args, all, out);
  if (name === 'git') git(args, out, deeper);
  system(name, args, all, dialect, out);
  uploads(name, args, all, out);

  if (dialect === 'ps') {
    const text = c.words.filter((w) => !w.q).map((w) => w.t).join(' ');
    if (/frombase64string/i.test(text)) out.add('Decodes hidden (base64) content');
    if (/\[(system\.)?io\.(directory|file)\]::delete/i.test(text)) out.add(R.rec);
    if (/\.upload(string|file|data|values)/i.test(text)) out.add(R.sends);
  }

  // Secrets: what is read, not what is merely named.
  if (!NO_READ.test(name)) {
    let paths = args.filter((a) => !a.startsWith('-'));
    if (/^(grep|egrep|fgrep|rg|sed|awk|select-string|sls|findstr)$/.test(name)) paths = paths.slice(1);
    if (/^(cp|mv|copy|move|copy-item|move-item)$/.test(name)) paths = paths.slice(0, -1);
    if (paths.some(isCredential)) out.add(R.secrets);
  }
  if (c.redirs.some((r) => r.op === '<' && isCredential(r.to))) out.add(R.secrets);
  if ((name === 'gh' && /^auth (token\b|status .*(-t\b|--show-token))/.test(all)) || (name === 'git' && /^credential fill/.test(all)) || (name === 'cmdkey' && /\/list/i.test(all)) || (name === 'security' && /^find-\w+-password/.test(all))) out.add('Reads saved passwords or tokens');

  // Where it writes: redirections, and the commands that only write.
  const plain = args.filter((a) => !a.startsWith('-'));
  const targets = c.redirs.filter((r) => r.op.startsWith('>')).map((r) => r.to);
  if (/^(tee|tee-object)$/.test(name)) targets.push(...plain);
  else if (/^(cp|mv|copy|move|copy-item|move-item)$/.test(name)) targets.push(...plain.slice(-1));
  else if (/^(set-content|add-content|out-file|sc|ac)$/.test(name) && dialect === 'ps') {
    const p = args.findIndex((a) => /^-(path|filepath|literalpath)$/i.test(a));
    targets.push(p >= 0 ? (args[p + 1] ?? '') : (plain[0] ?? ''));
  }
  for (const t of targets) {
    if (/^(\/dev\/(sd|nvme|hd|disk|mapper)|\\\\\.\\physicaldrive)/i.test(t)) out.add('Can overwrite or erase a disk');
    // A variable or pattern could be anything; say nothing rather than guess.
    else if (t && !/^(\/dev\/|nul$)|[$%*?]/i.test(t)) writesTo(t, ctx, out, true);
  }
}

function deletes(name: string, args: string[], all: string, out: Set<string>): void {
  if (/^(rm|remove-item|ri|del|erase|rd|rmdir)$/.test(name)) {
    if ((name === 'rm' && short(args, 'rR')) || has(args, '--recursive') || param(args, 'Recurse', name === 'rmdir' ? 2 : 1) || slash(args, 's')) out.add(R.rec);
    else if ((name === 'rm' && short(args, 'f')) || has(args, '--force') || param(args, 'Force', 2) || slash(args, 'fq')) out.add(R.forced);
    if (args.some((a) => /^(\.?\/?\*|\*\.\*|\.|~\/?\*?|\/|[A-Za-z]:[\\/]?\*?)$/.test(a))) out.add('Deletes everything in a folder');
  } else if (name === 'find' && (has(args, '-delete') || /-(exec|execdir|ok)\s+(\S*\/)?(rm|shred|unlink)\b/.test(all))) out.add('Deletes every file it finds');
  else if (name === 'rimraf' || (/^(npx|pnpx|bunx)$/.test(name) && /(^|\s)(rimraf|del-cli)(@\S+)?(\s|$)/.test(all))) out.add(R.rec);
  else if (/^(shred|sdelete)$/.test(name)) out.add('Deletes files for good');
  else if ((name === 'rsync' && args.some((a) => a.startsWith('--delete'))) || (name === 'robocopy' && /\/(mir|purge)\b/i.test(all))) out.add('Deletes files that are missing in the source');
  else if (/^(clear-content|truncate)$/.test(name)) out.add('Empties a file');
}

function git(args: string[], out: Set<string>, deeper: (t: string, d: Dialect) => void): void {
  const a = [...args];
  while (a.length && a[0].startsWith('-')) {
    const f = a.shift()!;
    if (f === '-c') {
      const v = a.shift() ?? '';
      if (/^(core\.(hookspath|fsmonitor|sshcommand)|alias\.)/i.test(v)) out.add(R.program);
      if (/^alias\.[^=]*=!/i.test(v)) deeper(v.slice(v.indexOf('!') + 1), 'bash');
    } else if (/^(-C|--git-dir|--work-tree|--namespace|--exec-path|--config-env)$/.test(f)) a.shift();
  }
  const sub = a.shift() ?? '';
  // What follows -m is the message, never a flag.
  const x: string[] = [];
  for (let i = 0; i < a.length; i++) {
    if (/^(commit|tag|merge|stash)$/.test(sub) && /^(-[a-z]*m|--message|-F|--file|--author|--date)$/.test(a[i])) i++;
    else x.push(a[i]);
  }
  const plain = x.filter((y) => !y.startsWith('-'));
  const force = has(x, '--force') || short(x, 'f');
  switch (sub) {
    case 'push':
      if (force || has(x, '--force-with-lease', '--mirror', '--prune') || plain.some((y) => y.startsWith('+'))) out.add('Overwrites what is on the remote (force push)');
      if (short(x, 'd') || has(x, '--delete') || plain.some((y) => /^:./.test(y))) out.add('Deletes a branch on the remote');
      break;
    case 'reset':
      if (has(x, '--hard', '--merge')) out.add(R.discards);
      break;
    case 'clean':
      if (force && !short(x, 'n') && !has(x, '--dry-run')) out.add('Deletes files git doesn’t track');
      break;
    case 'branch':
      if (short(x, 'D') || ((short(x, 'd') || has(x, '--delete')) && force)) out.add('Deletes a branch even if it isn’t merged');
      else if (force || short(x, 'MC')) out.add(R.moves);
      break;
    case 'checkout': {
      const dd = x.indexOf('--');
      const makes = short(x, 'bBt') || has(x, '--track', '--orphan', '--detach');
      if (force || has(x, '--ours', '--theirs') || (dd >= 0 && dd < x.length - 1) || plain.some((y) => /^(\.|\.\/|:\/|\*)$/.test(y)) || (!makes && (plain.length > 1 || /\.[a-z]\w{0,4}$/i.test(plain[0] ?? '')))) out.add(R.discards);
      else if (short(x, 'B')) out.add(R.moves);
      break;
    }
    case 'switch':
      if (force || has(x, '--discard-changes')) out.add(R.discards);
      else if (short(x, 'C') || has(x, '--force-create')) out.add(R.moves);
      break;
    case 'restore':
      if (!(short(x, 'S') || has(x, '--staged')) || short(x, 'W') || has(x, '--worktree')) out.add(R.discards);
      break;
    case 'stash':
      if (/^(drop|clear)$/.test(plain[0] ?? '')) out.add('Deletes stashed changes');
      break;
    case 'rebase':
      if (!has(x, '--abort', '--quit', '--show-current-patch')) out.add(R.history);
      break;
    case 'commit':
      if (has(x, '--amend')) out.add('Rewrites the last commit');
      break;
    case 'filter-branch':
    case 'filter-repo':
    case 'update-ref':
    case 'replace':
      out.add(R.history);
      break;
    case 'reflog':
      if (/^(expire|delete)$/.test(plain[0] ?? '')) out.add(R.history);
      break;
    case 'prune':
    case 'gc':
      if (sub === 'prune' || x.some((y) => /^--prune=(now|all)/.test(y))) out.add('Deletes commits that could still be recovered');
      break;
    case 'tag':
      if (force || short(x, 'd') || has(x, '--delete')) out.add('Deletes or moves a tag');
      break;
    case 'worktree':
      if (plain[0] === 'remove' && force) out.add(R.discards);
      break;
    case 'rm':
      if (force && !has(x, '--cached')) out.add(R.discards);
      break;
    case 'config':
      if (plain.length < 2 || /^(get|list)$/.test(plain[0]) || has(x, '--get', '--get-all', '--get-regexp', '--list')) break;
      if (has(x, '--global', '--system')) out.add('Changes git’s settings for all projects');
      if (/^(core\.(hookspath|fsmonitor|sshcommand)|alias\.|credential\.)/i.test(plain.find((y) => y.includes('.')) ?? '')) out.add(R.program);
      break;
    case 'submodule':
      if (plain[0] === 'foreach') deeper(plain.slice(1).join(' '), 'bash');
      break;
  }
}

function system(name: string, args: string[], all: string, dialect: Dialect, out: Set<string>): void {
  if (/^(mkfs(\..*)?|fdisk|diskpart|parted|wipefs|format-volume|clear-disk|initialize-disk|remove-partition|dd)$/.test(name) || (name === 'format' && /^[a-z]:/i.test(args[0] ?? ''))) out.add('Can overwrite or erase a disk');
  if (name === 'regedit' || (name === 'reg' && /^(add|delete|import|restore|load|unload|copy)\b/i.test(all))) out.add(R.registry);
  if (/^((set|new|remove|clear|rename)-item(property)?|sp|ri|rp|ni|rm|del)$/.test(name) && /(^|\s)(hk(lm|cu|cr|u|cc):|registry::)/i.test(all)) out.add(R.registry);
  if (/^(shutdown|reboot|halt|poweroff|restart-computer|stop-computer|logoff)$/.test(name)) out.add('Shuts down or restarts the PC');
  if (
    /^(bcdedit|wbadmin|vssadmin|netsh|takeown|setx|set-executionpolicy|set-mppreference|add-mppreference|set-acl|new-service|set-service|remove-service|register-scheduledtask|unregister-scheduledtask|launchctl|visudo|useradd|userdel|passwd|iptables|new-localuser|add-localgroupmember|disable-netfirewallrule|set-netfirewallprofile|wevtutil|clear-eventlog)$/.test(name) ||
    (name === 'crontab' && all !== '-l') ||
    (/^i?cacls$/.test(name) && args.length > 1) ||
    (name === 'schtasks' && /\/(create|delete|change|run)\b/i.test(all)) ||
    (name === 'sc' && dialect !== 'ps' && /^(create|delete|config|stop|start)\b/i.test(all)) ||
    (name === 'systemctl' && /\b(stop|disable|enable|mask|edit|restart|poweroff|reboot)\b/.test(all)) ||
    (name === 'net' && /^(user|localgroup|stop|share)\s+\S+\s+\S/i.test(all)) ||
    (name === 'cipher' && /\/w/i.test(all))
  )
    out.add(R.system);
  if (/^(chmod|chown|chgrp)$/.test(name) && (short(args, 'R') || has(args, '--recursive'))) out.add('Changes permissions of a whole folder');
  if (name === 'chmod' && /(^|\s)0?777(\s|$)/.test(all)) out.add('Lets anyone change these files');
}

const LOCAL_URL = /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)([:/?#]|$)/i;

function uploads(name: string, args: string[], all: string, out: Set<string>): void {
  const urls = args.filter((a) => /^https?:\/\//i.test(a) || LOCAL_URL.test(a));
  // A dev server on this PC is not another computer.
  const local = urls.length > 0 && urls.every((u) => LOCAL_URL.test(u));
  if (name === 'curl' && !local) {
    const cluster = args.some((a) => {
      if (!/^-[A-Za-z]/.test(a)) return false;
      for (const l of a.slice(1)) {
        if ('dFT'.includes(l)) return true;
        // These take a value, so the rest of the word is no flag.
        if ('oHAuebcxmwKXyYzCDEPQrt'.includes(l)) return false;
      }
      return false;
    });
    if (cluster || /(?:^|\s)(?:-X\s*|--request[ =])(POST|PUT|PATCH|DELETE)\b/i.test(all) || args.some((a) => /^--(data|form|json|upload-file|url-query)/.test(a))) out.add(R.sends);
  }
  if (name === 'wget' && !local && args.some((a) => /^--(post-|body-|method)/.test(a))) out.add(R.sends);
  if (/^(iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget)$/.test(name) && !local && (param(args, 'Body', 2) || param(args, 'InFile', 2) || param(args, 'Form', 3) || /-me\w*[ :](post|put|patch|delete)\b/i.test(all))) out.add(R.sends);
  if (/^(scp|pscp|sftp|ftp|tftp|nc|ncat|netcat|socat|telnet|send-mailmessage|sendmail|rclone|azcopy|gsutil)$/.test(name) && args.length > 0) out.add(R.sends);
  if (name === 'rsync' && args.some((a) => /^([\w.-]+@)?[\w.-]{2,}:/.test(a))) out.add(R.sends);
  if (name === 'ssh' && args.length > 0 && all !== '-V') out.add('Runs commands on another computer');
  if ((name === 'aws' && /^s3 (cp|sync|mv|rm)\b/.test(all)) || (name === 'start-bitstransfer' && /upload/i.test(all))) out.add(R.sends);
  if (/^(npm|pnpm|yarn|bun|cargo|twine|gem|dotnet|docker)$/.test(name) && /^(npm )?(publish|upload|push|nuget push)\b/.test(all) && !has(args, '--dry-run')) out.add('Publishes to a registry');
  if (name === 'gh' && /^(gist create|release (create|upload))\b/.test(all)) out.add('Publishes to GitHub');
  if (name === 'gh' && (/^(repo|release|secret|issue|gist|run|cache) delete\b/.test(all) || (/^api\b/.test(all) && /(-X|--method)[ =]?(delete|put)/i.test(all)))) out.add('Deletes or replaces something on GitHub');
}
