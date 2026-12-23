import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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

/** Every package that is there at runtime, read from the folders: a marrow has no npm (COCKPIT-12, D3). */
function runtimePackages(): string[] {
  const names = new Set<string>();
  const seen = new Set<string>();
  const missing: string[] = [];
  const visit = (dir: string) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as Record<'dependencies' | 'optionalDependencies' | 'peerDependencies', Record<string, string> | undefined>;
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) {
      let at = dir;
      while (!existsSync(path.join(at, 'node_modules', name, 'package.json')) && path.dirname(at) !== at) at = path.dirname(at);
      const found = path.join(at, 'node_modules', name);
      if (existsSync(path.join(found, 'package.json'))) {
        names.add(name);
        visit(found);
      } else if (pkg.dependencies?.[name] && !pkg.optionalDependencies?.[name]) missing.push(name);
    }
  };
  visit(ROOT);
  // PRIV-1: the Agent SDK's peers (@anthropic-ai/sdk, zod, the MCP SDK) are left out on purpose
  // (.npmrc): it loads none of them. Anything else must be there to be checked.
  expect(missing).toEqual([]);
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
