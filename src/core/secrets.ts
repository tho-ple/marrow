/**
 * SEC-1: the changes go to the model (the drafted message) and into a commit without my reading
 * every line, so both look for secrets first: files that usually hold them, and added lines that
 * contain one. Few false positives on purpose, or I'd learn to click it away. Values never leave
 * this module except inside an HMAC: findings carry a masked text.
 */
import { createHmac } from 'node:crypto';

export interface SecretFinding {
  file: string;
  /** null: the file itself is the finding. */
  line: number | null;
  kind: string;
  masked: string;
}
/** Findings as the UI gets them, with the token that stands for exactly these. */
export interface SecretsView {
  findings: SecretFinding[];
  token: string;
}
export interface RawFinding extends SecretFinding {
  value: string;
}
export interface ScanLine {
  no: number;
  text: string;
}
/** A changed file with what the change adds to it. */
export interface ScanFile {
  path: string;
  deleted: boolean;
  lines: ScanLine[];
}

// ---------- files that usually hold secrets ----------

const NAMES: Array<[RegExp, string]> = [
  [/(^|\/)\.env(\.[^/]+)?$|\.env$/i, 'environment file'],
  [/\.(pem|pfx|p12|ppk|jks|keystore|kdbx)$/i, 'key or certificate file'],
  [/(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i, 'private SSH key'],
  [/(^|\/)(credentials|client_secret[^/]*|service[-_]account[^/]*|secrets)\.json$/i, 'credentials file'],
  [/(^|\/)(\.netrc|_netrc|\.pgpass|\.git-credentials|\.htpasswd)$|(^|\/)\.aws\/credentials$/i, 'credentials file'],
  [/(^|\/)\.claude\/settings\.local\.json$/i, 'local Claude settings'],
  [/\.tfstate(\.backup)?$/i, 'Terraform state'],
];
const EXAMPLE_NAME = /\.(example|sample|template|dist|tpl)$|(^|[./_-])(example|sample|template)\.(env|json)$/i;

export function riskyName(file: string): string | null {
  const p = file.replace(/\\/g, '/');
  if (EXAMPLE_NAME.test(p)) return null;
  return NAMES.find(([re]) => re.test(p))?.[1] ?? null;
}

// ---------- secrets in a line ----------

interface Pattern {
  kind: string;
  /** The group `v` is the value. */
  re: RegExp;
  /** Shown before the dots: says which token it is, gives nothing away. */
  show?: string;
  ok?: (value: string, m: RegExpExecArray, file: string, line: string) => boolean;
}

const PLACEHOLDER = /change.?me|example|placeholder|your[-_ ]?|dummy|sample|redacted|insert|replace|todo|foobar|x{4,}|\*{3,}|\.{3}|^(.)\1+$|^<|>$|\$\{|\{\{|%\(|^\$|^%|^@|^env[.:]/i;
/** A literal someone would use as a secret: not a placeholder, a name, a path or a reference. */
function literal(v: string): boolean {
  if (v.length < 8 || PLACEHOLDER.test(v) || /\s/.test(v)) return false;
  if (/^(https?:|[./~\\]|[A-Za-z]:[\\/])/.test(v) || /[()[\]{}<>]/.test(v)) return false;
  if (/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(v) || /^(test|fake|mock|secret|password|passwort)[-_]?\w{0,4}$/i.test(v)) return false;
  return /[A-Za-z]/.test(v) && /[\d!@#$%^&*+=?~]/.test(v);
}
const localHost = (h: string) => /^(localhost|127\.|\[?::1|host\.docker\.internal|\(local|\.$|\.\\)/i.test(h);

function realJwt(v: string): boolean {
  try {
    const [head, body] = v.split('.').slice(0, 2).map((x) => JSON.parse(Buffer.from(x, 'base64url').toString('utf8')) as Record<string, unknown>);
    // The sample token from jwt.io is in half the world's docs.
    return typeof head.alg === 'string' && !!body && typeof body === 'object' && body.sub !== '1234567890';
  } catch {
    return false;
  }
}

const NAME = String.raw`(?:password|passwd|passwort|pwd|secret|client_?secret|secret_?key|api_?key|access_?token|auth_?token|refresh_?token|api_?token|bearer_?token|private_?key|signing_?key|encryption_?key|account_?key)`;
const CONFIG_FILE = /\.(ya?ml|properties|ini|conf|cfg|toml|env)$|(^|\/)\.env/i;

const PATTERNS: Pattern[] = [
  { kind: 'AWS access key', re: /\b(?<v>(?:AKIA|ASIA)[A-Z2-7]{16})\b/, show: 'AKIA', ok: (v) => !/EXAMPLE$/.test(v) },
  { kind: 'AWS secret key', re: /aws_?secret(?:_?access)?_?key["']?\s*[:=]\s*["']?(?<v>[A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/i, ok: (v) => !/EXAMPLE/.test(v) },
  { kind: 'GitHub token', re: /\b(?<v>gh[pousr]_[A-Za-z0-9]{36,})\b/, show: 'gh_' },
  { kind: 'GitHub token', re: /\b(?<v>github_pat_[A-Za-z0-9_]{60,})\b/, show: 'github_pat_' },
  { kind: 'GitLab token', re: /\b(?<v>glpat-[A-Za-z0-9_-]{20,})/, show: 'glpat-' },
  { kind: 'Anthropic key', re: /\b(?<v>sk-ant-[A-Za-z0-9_-]{24,})/, show: 'sk-ant-' },
  { kind: 'OpenAI key', re: /\b(?<v>sk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}|[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}|[A-Za-z0-9]{48}))(?![A-Za-z0-9])/, show: 'sk-' },
  { kind: 'Slack token', re: /\b(?<v>xox[abeprs]-\d{8,}-[A-Za-z0-9-]{10,})/, show: 'xox' },
  { kind: 'Slack webhook', re: /hooks\.slack\.com\/services\/(?<v>T[A-Z0-9]{6,}\/B[A-Z0-9]{6,}\/[A-Za-z0-9]{16,})/ },
  { kind: 'Stripe key', re: /\b(?<v>[sr]k_live_[A-Za-z0-9]{16,})/, show: 'sk_live_' },
  { kind: 'Stripe webhook secret', re: /\b(?<v>whsec_[A-Za-z0-9+/=]{24,})/, show: 'whsec_' },
  { kind: 'Google API key', re: /\b(?<v>AIza[A-Za-z0-9_-]{35})(?![A-Za-z0-9_-])/, show: 'AIza' },
  { kind: 'npm token', re: /\b(?<v>npm_[A-Za-z0-9]{36})\b/, show: 'npm_' },
  { kind: 'npm token', re: /_authToken\s*=\s*(?<v>[^\s$]{10,})/ },
  { kind: 'Azure storage key', re: /AccountKey=(?<v>[A-Za-z0-9+/]{80,}={0,2})/i },
  { kind: 'JSON Web Token', re: /\b(?<v>eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{20,})/, show: 'eyJ', ok: realJwt },
  {
    kind: 'password in a URL',
    re: /\b[a-z][a-z0-9+.-]{1,30}:\/\/[^\s:@/'"`]{1,200}:(?<v>[^\s@/'"`]{4,200})@(?<host>[^\s/:'"`]+)/i,
    ok: (v, m) => !PLACEHOLDER.test(v) && !/^(password|passwd|pass|pwd|secret)$/i.test(v) && !/^[{[(]/.test(v) && !localHost(m.groups!.host) && !PLACEHOLDER.test(m.groups!.host),
  },
  {
    kind: 'password in a connection string',
    re: /\b(?:password|pwd)\s*=\s*(?<v>[^;'"`\s]{4,})/i,
    ok: (v, _m, _f, line) => {
      const host = /\b(?:server|data source|host|address)\s*=\s*(?:tcp:)?([^;,'"`]+)/i.exec(line);
      return !!host && /;/.test(line) && !localHost(host[1].trim()) && !PLACEHOLDER.test(v) && !/^[{[(+]/.test(v);
    },
  },
  { kind: 'secret in the code', re: new RegExp(String.raw`${NAME}["'\`]?\s*\]?\s*(?::\s*[A-Za-z]+\s*=|:=|=>|[:=])\s*[@$bfru]?(?<q>["'\`])(?<v>[^"'\`]{8,200})\k<q>`, 'i'), ok: literal },
  // Unquoted only where that is how values are written; in code it would be a variable.
  { kind: 'secret in the config', re: new RegExp(String.raw`^\s*(?:-\s+)?(?:export\s+)?["']?[\w.-]{0,80}${NAME}["']?\s*[:=]\s*(?<v>[^\s"'#]{8,200})\s*(?:#.*)?$`, 'i'), ok: (v, _m, file) => CONFIG_FILE.test(file) && literal(v) },
];

interface Hit {
  kind: string;
  value: string;
  show: string;
}

const MAX_LINE = 20_000;

/** Secrets in one line; a value two patterns see counts once, as what the first one calls it. */
function lineHits(file: string, line: string): Hit[] {
  const out: Hit[] = [];
  // Minified code: in pieces that overlap, so a key on the seam is still seen.
  for (let at = 0; at === 0 || at < line.length; at += MAX_LINE - 400) {
    const text = line.slice(at, at + MAX_LINE);
    for (const p of PATTERNS) {
      for (const m of text.matchAll(new RegExp(p.re.source, `${p.re.flags}g`))) {
        const value = m.groups!.v;
        if (out.some((h) => h.value.includes(value) || value.includes(h.value))) continue;
        if (!p.ok || p.ok(value, m as RegExpExecArray, file, text)) out.push({ kind: p.kind, value, show: p.show ?? '' });
      }
    }
  }
  return out;
}

const PEM_BEGIN = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;
const PEM_END = /-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;
const PEM_BODY = /[A-Za-z0-9+/=]{40,}/;

const DOTS = '••••••••';

export function scanFile(f: ScanFile): RawFinding[] {
  if (f.deleted) return [];
  const out: RawFinding[] = [];
  const name = riskyName(f.path);
  if (name) out.push({ file: f.path, line: null, kind: name, masked: '', value: '' });
  f.lines.forEach((l, i) => {
    const begin = PEM_BEGIN.exec(l.text);
    // Only with key material after it: code that knows the header is no key.
    if (begin && [l.text.slice(begin.index + begin[0].length), ...f.lines.slice(i + 1, i + 6).map((x) => x.text)].some((t) => PEM_BODY.test(t)))
      out.push({ file: f.path, line: l.no, kind: 'private key', masked: begin[0], value: begin[0] });
    for (const h of lineHits(f.path, l.text)) out.push({ file: f.path, line: l.no, kind: h.kind, masked: `${h.show}${DOTS}`, value: h.value });
  });
  return out;
}

export const scanFiles = (files: ScanFile[]): RawFinding[] => files.flatMap(scanFile);

/** Identity of a finding without its value; the line may move. */
export const findingKey = (f: RawFinding, key: Buffer) => createHmac('sha256', key).update(JSON.stringify([f.file, f.kind, f.value])).digest('hex');

/**
 * What I approve: these findings, and the files they are in as they are now. A new secret, or any
 * change to a file with one, needs a new look; changes elsewhere don't.
 */
export function secretsView(files: ScanFile[], key: Buffer): SecretsView | null {
  const raw = scanFiles(files);
  if (!raw.length) return null;
  const flagged = new Set(raw.map((f) => f.file));
  const h = createHmac('sha256', key);
  for (const k of raw.map((f) => findingKey(f, key)).sort()) h.update(k);
  for (const f of files.filter((x) => flagged.has(x.path)).sort((a, b) => (a.path < b.path ? -1 : 1))) h.update(JSON.stringify([f.path, f.lines.map((l) => l.text)]));
  return { findings: raw.map(({ file, line, kind, masked }) => ({ file, line, kind, masked })), token: h.digest('hex') };
}

// ---------- the diff as git writes it ----------

/** Git's C-quoted paths ("a/\303\244.txt") back to text. */
function unquote(s: string): string {
  if (!/^".*"$/.test(s)) return s;
  const bytes: number[] = [];
  const body = s.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const oct = /^\\([0-7]{3})/.exec(body.slice(i));
    if (oct) {
      bytes.push(parseInt(oct[1], 8));
      i += 3;
    } else if (body[i] === '\\') {
      const c = body[++i];
      bytes.push(...Buffer.from(({ n: '\n', t: '\t', r: '\r' } as Record<string, string>)[c] ?? c ?? ''));
    } else {
      const ch = String.fromCodePoint(body.codePointAt(i)!);
      bytes.push(...Buffer.from(ch));
      i += ch.length - 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}
const pathIn = (s: string) => unquote(s).replace(/^[ab]\//, '');

interface DiffPart {
  kind: 'head' | 'hunk' | 'add' | 'del' | 'ctx';
  /** Index into the lines of the diff. */
  at: number;
  no: number;
}
interface DiffSection {
  oldPath: string;
  path: string;
  binary: boolean;
  parts: DiffPart[];
}

/**
 * Hunks are read by their counts, so no content line can pass for a header (an added line `++ x`
 * reads `+++ x`): what this misses, the scan misses.
 */
function sections(lines: string[]): DiffSection[] {
  const out: DiffSection[] = [];
  let cur: DiffSection | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  let no = 0;
  lines.forEach((line, at) => {
    if (cur && (oldLeft > 0 || newLeft > 0)) {
      if (line[0] === '+') {
        cur.parts.push({ kind: 'add', at, no: no++ });
        newLeft--;
      } else if (line[0] === '-') {
        cur.parts.push({ kind: 'del', at, no });
        oldLeft--;
      } else if (line[0] !== '\\') {
        cur.parts.push({ kind: 'ctx', at, no: no++ });
        oldLeft--;
        newLeft--;
      }
      return;
    }
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git ("a\/.*"|a\/.*) ("b\/.*"|b\/.*)$/.exec(line);
      cur = { oldPath: m ? pathIn(m[1]) : '', path: m ? pathIn(m[2]) : '', binary: false, parts: [] };
      out.push(cur);
    }
    if (!cur) return;
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldLeft = Number(hunk[1] ?? 1);
      newLeft = Number(hunk[3] ?? 1);
      no = Number(hunk[2]);
      cur.parts.push({ kind: 'hunk', at, no });
      return;
    }
    const from = /^(?:--- |rename from )(.+?)\t?$/.exec(line);
    const to = /^(?:\+\+\+ |rename to )(.+?)\t?$/.exec(line);
    if (from && from[1] !== '/dev/null') cur.oldPath = pathIn(from[1]);
    if (to && to[1] !== '/dev/null') cur.path = pathIn(to[1]);
    if (/^(Binary files|GIT binary patch)/.test(line)) cur.binary = true;
    cur.parts.push({ kind: 'head', at, no: 0 });
  });
  return out;
}

const splitLines = (diff: string) => diff.split('\n').map((l) => l.replace(/\r$/, ''));

/** Added lines per file, and the files git calls binary (their content isn't in the diff). */
export function addedLines(diff: string): { lines: Map<string, ScanLine[]>; binary: Set<string> } {
  const all = splitLines(diff);
  const lines = new Map<string, ScanLine[]>();
  const binary = new Set<string>();
  for (const s of sections(all)) {
    if (s.binary) binary.add(s.path);
    lines.set(s.path, [...(lines.get(s.path) ?? []), ...s.parts.filter((p) => p.kind === 'add').map((p) => ({ no: p.no, text: all[p.at].slice(1) }))]);
  }
  return { lines, binary };
}

/**
 * The diff as the model gets it. A message needs no secret, so none goes out, approved or not:
 * files that hold secrets lose their content, and values in added, removed or context lines are masked.
 */
export function maskDiff(diff: string): string {
  const all = splitLines(diff);
  const drop = new Set<number>();
  for (const s of sections(all)) {
    const body = s.parts.filter((p) => p.kind !== 'head');
    if (riskyName(s.path) || riskyName(s.oldPath)) {
      body.forEach((p, i) => (i === 0 ? (all[p.at] = '(content left out)') : drop.add(p.at)));
      continue;
    }
    let inKey = false;
    for (const p of body) {
      const sign = p.kind === 'hunk' ? '' : all[p.at].slice(0, 1);
      let t = p.kind === 'hunk' ? all[p.at] : all[p.at].slice(1);
      if (p.kind === 'hunk') inKey = false;
      if (inKey || PEM_BEGIN.test(t)) {
        inKey = !PEM_END.test(t);
        t = t.replace(/[A-Za-z0-9+/=]{40,}/g, '…').replace(/^[A-Za-z0-9+/=]+$/, '…');
      }
      for (const h of lineHits(s.path, t)) t = t.split(h.value).join(`${h.show}…`);
      all[p.at] = sign + t;
    }
  }
  return all.filter((_l, i) => !drop.has(i)).join('\n');
}
