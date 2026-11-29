import { execSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');

const TELEMETRY = [
  /^@sentry\//,
  /^electron-updater$/,
  /^update-electron-app$/,
  /applicationinsights/,
  /mixpanel/,
  /posthog/,
  /amplitude/,
  /bugsnag/,
  /^newrelic$/,
  /^dd-trace$/,
  /^@segment\//,
  /analytics/,
  /telemetry/,
];

function runtimePackages(): string[] {
  // PRIV-1: the Agent SDK's peers (@anthropic-ai/sdk, zod, the MCP SDK) are left out on purpose
  // (.npmrc): it loads none of them. npm ls reports them missing and exits non-zero; the list it
  // prints is still complete, so read it and check every package that is there.
  let out: string;
  try {
    out = execSync('npm ls --omit=dev --all --json', { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    out = String((e as { stdout?: string }).stdout ?? '');
    const problems = (JSON.parse(out) as { problems?: string[] }).problems ?? [];
    expect(problems.filter((p) => !/^missing: (@anthropic-ai\/sdk|@modelcontextprotocol\/sdk|zod)@\S+, required by @anthropic-ai\/claude-agent-sdk@/.test(p))).toEqual([]);
  }
  const names = new Set<string>();
  const walk = (deps: Record<string, { dependencies?: Record<string, unknown> }> | undefined) => {
    for (const [name, d] of Object.entries(deps ?? {})) {
      names.add(name);
      walk(d.dependencies as never);
    }
  };
  walk(JSON.parse(out).dependencies);
  return [...names];
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : /\.ts$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : [];
  });
}

describe('no data leaves my PC', () => {
  it('ships no telemetry, crash reporting or auto-update package', () => {
    const pkgs = runtimePackages();
    expect(pkgs.length).toBeGreaterThan(0);
    expect(pkgs.filter((p) => TELEMETRY.some((re) => re.test(p)))).toEqual([]);
  });

  it('never starts the crash reporter or auto-updater, and turns the spellchecker off', () => {
    const code = sources(path.join(ROOT, 'src')).map((f) => readFileSync(f, 'utf8'));
    expect(code.filter((c) => /crashReporter\.start|autoUpdater|update-electron-app/.test(c))).toEqual([]);
    const main = readFileSync(path.join(ROOT, 'src', 'main', 'main.ts'), 'utf8');
    expect(main).toContain('setSpellCheckerEnabled(false)');
    expect(main).toContain('onBeforeRequest');
  });
});
