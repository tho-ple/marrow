import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * `npm run installer`: release/Marrow-Setup-<version>.exe, a per-user installer (no admin rights).
 * No updater, no publishing: the app still makes no connection of its own. Building it fetches
 * electron-builder's NSIS once, on this PC only.
 */
const root = path.resolve(import.meta.dirname, '..');
// electron-builder lives in its own folder, so installing Marrow itself doesn't fetch it.
const tool = path.join(root, 'scripts', 'installer');
execFileSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: tool, stdio: 'inherit', shell: true });
const { build, Platform } = createRequire(path.join(tool, 'package.json'))('electron-builder');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const stage = path.join(root, 'release', 'app');
// Electron fetches its binary on first use, not on `npm ci`: ask for it so a fresh checkout (CI) has dist/.
createRequire(path.join(root, 'package.json'))('electron');

execFileSync(process.execPath, ['build.mjs'], { cwd: root, stdio: 'inherit' });

// Only what runs: esbuild bundled the rest. The SDK's own Claude binary stays out, Marrow uses mine.
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
await cp(path.join(root, 'dist'), path.join(stage, 'dist'), { recursive: true, filter: (f) => !/\.map$|cockpit-bundle\.js$/.test(f) });
const runtime = ['node-pty', '@anthropic-ai/claude-agent-sdk'];
for (const name of runtime) {
  const from = path.join(root, 'node_modules', name);
  await cp(from, path.join(stage, 'node_modules', name), {
    recursive: true,
    filter: (f) => {
      const rel = path.relative(from, f).split(path.sep).join('/');
      return !/\.(pdb|map|d\.ts|d\.mts)$|\.test\.js$/.test(rel) && !(name === 'node-pty' && /^(deps|src|scripts|third_party|typings|binding\.gyp)(\/|$)|^prebuilds\/(?!win32-x64)[^/]+/.test(rel));
    },
  });
}
await writeFile(
  path.join(stage, 'package.json'),
  JSON.stringify({ name: pkg.name, productName: pkg.productName, version: pkg.version, description: pkg.description, author: 'Marrow', main: pkg.main, dependencies: Object.fromEntries(runtime.map((n) => [n, pkg.dependencies[n]])) }, null, 2),
);

await build({
  targets: Platform.WINDOWS.createTarget(['nsis']),
  publish: 'never',
  projectDir: root,
  config: {
    appId: 'local.marrow.app',
    productName: pkg.productName,
    electronVersion: JSON.parse(await readFile(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version,
    electronDist: path.join(root, 'node_modules', 'electron', 'dist'),
    directories: { app: stage, output: path.join(root, 'release'), buildResources: path.join(root, 'scripts', 'installer') },
    // Plain files: the hook and the CLI are copied out of dist, node-pty starts an exe of its own.
    asar: false,
    npmRebuild: false,
    files: ['**/*'],
    publish: null,
    win: { icon: path.join(root, 'assets', 'brand', 'icons', 'marrow.ico') },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowElevation: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: false,
      deleteAppDataOnUninstall: false,
      differentialPackage: false,
      artifactName: 'Marrow-Setup-${version}.${ext}',
      include: path.join(root, 'scripts', 'installer', 'uninstall.nsh'),
    },
  },
});
