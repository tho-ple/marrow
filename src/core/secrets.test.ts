import { describe, expect, it } from 'vitest';
import { DRAFT_ARGS } from './commit';
import { addedLines, maskDiff, riskyName, scanFile, scanFiles, secretsView, type ScanFile } from './secrets';

// Put together here, so no scanner (ours included) sees a secret in this file.
const j = (...p: string[]) => p.join('');
const rep = (s: string, n: number) => s.repeat(n);
const PW = j('Tr0ub4', 'dor&3x');
const ANT = j('sk-', 'ant-api03-', rep('Ab3_', 10));
const GH = j('gh', 'p_', rep('aB3d', 9));
const BEGIN = j('-----BEGIN RSA ', 'PRIVATE KEY-----');
const END = j('-----END RSA ', 'PRIVATE KEY-----');
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const JWT = (sub: string) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, name: 'x' })}.${rep('aB3_', 10)}`;

const file = (path: string, ...lines: string[]): ScanFile => ({ path, deleted: false, lines: lines.map((text, i) => ({ no: i + 1, text })) });
const kinds = (path: string, ...lines: string[]) => scanFile(file(path, ...lines)).map((f) => `${f.line}:${f.kind}`);
const KEY = Buffer.alloc(32, 1);

describe('SEC-1: files that usually hold secrets', () => {
  it('knows them, and lets examples through', () => {
    for (const p of ['.env', 'app/.env.local', '.env.production', 'prod.env', 'certs/server.pem', 'a.pfx', 'b.P12', 'home/id_rsa', 'id_ed25519', 'credentials.json', '.claude/settings.local.json', 'x/.netrc', '.git-credentials', 'service-account-prod.json', 'infra/terraform.tfstate', 'dir\\.env']) expect(riskyName(p), p).not.toBeNull();
    for (const p of ['.env.example', '.env.sample', '.env.template', '.env.local.example', 'id_rsa.pub', 'environment.ts', 'env.ts', '.envrc', 'src/credentials.ts', '.claude/settings.json', 'package.json', 'example.env']) expect(riskyName(p), p).toBeNull();
  });

  it('a deleted one is no finding', () => {
    expect(scanFile({ ...file('.env', 'A=b'), deleted: true })).toEqual([]);
  });
});

describe('SEC-1: secrets in added lines', () => {
  it('sees keys and tokens', () => {
    const cases: Array<[string, string]> = [
      ['AWS access key', j('AK', 'IA', 'Q3EGR7XZ2MNPLK5T')],
      ['AWS secret key', j('aws_secret_access_key = ', rep('aB3/', 10))],
      ['GitHub token', GH],
      ['GitHub token', j('github', '_pat_', rep('a1B2_', 15))],
      ['Anthropic key', ANT],
      ['OpenAI key', j('sk-', 'proj-', rep('aB3d', 12))],
      ['Slack token', j('xox', 'b-123456789012-', rep('aB3d', 5))],
      ['Slack webhook', j('https://hooks.slack', '.com/services/T01234567/B01234567/', rep('aB3d', 6))],
      ['Stripe key', j('sk', '_live_', rep('aB3d', 6))],
      ['Google API key', j('AI', 'za', rep('aB3d5', 7))],
      ['npm token', j('np', 'm_', rep('aB3d', 9))],
      ['GitLab token', j('gl', 'pat-', rep('aB3d', 5))],
      ['JSON Web Token', JWT('4711')],
    ];
    for (const [kind, text] of cases) expect(kinds('a.ts', `const x = f("${text}");`), kind).toEqual([`1:${kind}`]);
  });

  it('sees a private key only with its content', () => {
    expect(kinds('k.txt', BEGIN, rep('MIIEowIBAAKC', 5), END)).toEqual(['1:private key']);
    expect(kinds('k.txt', BEGIN, 'Proc-Type: 4,ENCRYPTED', '', rep('MIIEowIBAAKC', 5), END)).toEqual(['1:private key']);
    expect(kinds('k.ts', `const k = "${BEGIN}\\n${rep('MIIEowIBAAKC', 5)}\\n"`)).toEqual(['1:private key']);
    expect(kinds('check.ts', `if (text.includes('${BEGIN}')) throw new Error('key');`, 'return true;')).toEqual([]);
  });

  it('sees literal passwords and connection strings', () => {
    expect(kinds('a.ts', `const password = "${PW}";`)).toEqual(['1:secret in the code']);
    expect(kinds('a.cs', `public string ApiKey { get; set; }`, `options.ClientSecret = "${PW}";`)).toEqual(['2:secret in the code']);
    expect(kinds('a.json', `  "api_key": "${PW}",`)).toEqual(['1:secret in the code']);
    expect(kinds('a.py', `db["password"] = '${PW}'`)).toEqual(['1:secret in the code']);
    expect(kinds('app.yaml', `db_password: ${PW}`)).toEqual(['1:secret in the config']);
    expect(kinds('appsettings.json', `"Default": "Server=db01.corp;Database=x;User Id=sa;Password=${PW};"`)).toEqual(['1:password in a connection string']);
    expect(kinds('a.ts', `connect("postgres://app:${PW.replace('&', '')}@db.corp.local/x")`)).toEqual(['1:password in a URL']);
  });

  it('leaves placeholders, names and references alone', () => {
    for (const l of [
      'const password = process.env.DB_PASSWORD;',
      'password: string;',
      'password: "changeme123"',
      'apiKey: "YOUR_API_KEY_1"',
      'const secret = "<your-secret-1>";',
      'secretName: "my-secret-1"',
      'const PASSWORD_FIELD = "password-field-1";',
      'label: { password: "Enter password 1" }',
      'const apiKey = `${config.key1}`;',
      'if (password === "a1b2c3d4!") {',
      'const accessToken = "ACCESS_TOKEN_V2";',
      'apiKey: "xxxxxxxx1234"',
      'secret: ${{ secrets.DEPLOY_1 }}',
      'token = "https://example.com/oauth2"',
      'postgres://postgres:postgres1@localhost:5432/x',
      'postgres://user:password@db.corp/x',
      'redis://:${REDIS_PASSWORD}@cache.corp/0',
      'Server=localhost;Database=x;Password=Dev12345;',
      'sk-your-key-here',
      j('AK', 'IA', 'IOSFODNN7EXAMPLE'),
      JWT('1234567890'),
      `integrity sha512-${rep('aB3/', 20)}==`,
    ])
      expect(kinds('a.ts', l), l).toEqual([]);
    expect(kinds('deploy.yml', 'password: ${{ secrets.PW_1234 }}', 'password_file: /run/secrets/pw1', 'api_key: $API_KEY_1')).toEqual([]);
  });

  it('never carries the value, only what it is', () => {
    const v = secretsView([file('a.ts', `const k = "${ANT}"; const password = "${PW}";`)], KEY)!;
    expect(v.findings).toEqual([
      { file: 'a.ts', line: 1, kind: 'Anthropic key', masked: 'sk-ant-••••••••' },
      { file: 'a.ts', line: 1, kind: 'secret in the code', masked: '••••••••' },
    ]);
    expect(JSON.stringify(v)).not.toContain(PW);
    expect(JSON.stringify(v)).not.toContain(ANT.slice(8));
  });

  it('is quick on a minified line and sees a key on a seam', () => {
    const t0 = Date.now();
    expect(kinds('min.js', rep('a:"b/c",', 60_000))).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(kinds('min.js', `${rep('x;', 9_990)}"${GH}"${rep('y;', 9_990)}`)).toEqual(['1:GitHub token']);
  });
});

describe('SEC-1: what an approval stands for', () => {
  const a = file('a.ts', `const password = "${PW}";`);
  const other = file('b.ts', 'const x = 1;');

  it('holds while the files with findings stay as they are', () => {
    const t = secretsView([a, other], KEY)!.token;
    expect(secretsView([file('b.ts', 'const x = 2;'), a], KEY)!.token).toBe(t);
    expect(secretsView([file('a.ts', `const password = "${PW}9";`), other], KEY)!.token).not.toBe(t);
    expect(secretsView([file('a.ts', `const password = "${PW}";`, 'x'), other], KEY)!.token).not.toBe(t);
    expect(secretsView([a, file('b.ts', GH)], KEY)!.token).not.toBe(t);
    expect(secretsView([a], Buffer.alloc(32, 2))!.token).not.toBe(t);
    expect(secretsView([other], KEY)).toBeNull();
  });

  it('a file that is a finding itself counts with its content', () => {
    expect(secretsView([file('.env', 'A=1')], KEY)!.token).not.toBe(secretsView([file('.env', 'A=2')], KEY)!.token);
  });
});

describe('SEC-1: reading git’s diff', () => {
  it('finds added lines with their numbers, whatever they look like', () => {
    const d = addedLines(
      ['diff --git a/x.txt b/x.txt', 'index 1..2 100644', '--- a/x.txt', '+++ b/x.txt', '@@ -1,3 +1,5 @@ f', ' a', '-- old', '+++ b/fake.txt', '+diff --git a/q b/q', ' c', '+d', '\\ No newline at end of file', 'diff --git "a/\\303\\244 \\"q\\".txt" "b/\\303\\244 \\"q\\".txt"', '--- /dev/null', '+++ "b/\\303\\244 \\"q\\".txt"', '@@ -0,0 +1 @@', '+x\r', 'diff --git a/o.png b/o.png', 'Binary files a/o.png and b/o.png differ', ''].join('\n'),
    );
    expect(d.lines.get('x.txt')).toEqual([
      { no: 2, text: '++ b/fake.txt' },
      { no: 3, text: 'diff --git a/q b/q' },
      { no: 5, text: 'd' },
    ]);
    expect(d.lines.get('ä "q".txt')).toEqual([{ no: 1, text: 'x' }]);
    expect([...d.binary]).toEqual(['o.png']);
  });

  it('the model gets no secret, not even one being removed or a deleted .env', () => {
    const out = maskDiff(
      ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', `@@ -1,3 +1,3 @@ password = "${PW}"`, `-const k = "${GH}";`, '+const k = env.KEY;', ` const password = "${PW}";`, ' keep me', 'diff --git a/.env b/.env', 'deleted file mode 100644', '--- a/.env', '+++ /dev/null', '@@ -1 +0,0 @@', '-PLAIN=abc', 'diff --git a/k b/k', '--- a/k', '+++ b/k', '@@ -0,0 +1,4 @@', `+${BEGIN}`, `+${rep('MIIE', 16)}`, '+tail==', `+${END}`].join('\n'),
    );
    for (const s of [PW, GH, 'abc', rep('MIIE', 16), 'tail==']) expect(out).not.toContain(s);
    expect(out).toContain('keep me');
    expect(out).toContain('+const k = env.KEY;');
    expect(out).toContain('(content left out)');
    expect(scanFiles([...addedLines(out).lines].map(([path, lines]) => ({ path, deleted: false, lines }))).filter((f) => f.value)).toEqual([]);
  });
});

describe('the drafting Claude', () => {
  it('has no tools and no MCP servers', () => {
    expect(DRAFT_ARGS).toEqual(['-p', '--tools', '', '--strict-mcp-config']);
  });
});
