import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

// A marrow builds each version into a folder of its own (scripts/birth.mjs, src/main/live.ts).
const at = process.argv.indexOf('--out');
const out = at > 0 ? process.argv[at + 1] : 'dist';

await rm(out, { recursive: true, force: true });
await mkdir(`${out}/renderer/fonts`, { recursive: true });

// D3: Inter and JetBrains Mono ship with the app (both OFL); the CSP allows only local fonts.
const fonts = {
  'inter-latin.woff2': '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  'inter-latin-ext.woff2': '@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2',
  'inter-latin-italic.woff2': '@fontsource-variable/inter/files/inter-latin-wght-italic.woff2',
  'inter-latin-ext-italic.woff2': '@fontsource-variable/inter/files/inter-latin-ext-wght-italic.woff2',
  'jetbrains-mono-latin.woff2': '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2',
  'jetbrains-mono-latin-ext.woff2': '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-ext-wght-normal.woff2',
  'Inter-OFL.txt': '@fontsource-variable/inter/LICENSE',
  'JetBrainsMono-OFL.txt': '@fontsource-variable/jetbrains-mono/LICENSE',
};

const node = { bundle: true, sourcemap: true, logLevel: 'warning', platform: 'node', format: 'cjs', target: 'node22' };

await Promise.all([
  build({ ...node, entryPoints: ['src/main/main.ts'], outfile: `${out}/main.js`, external: ['electron', 'node-pty', '@anthropic-ai/claude-agent-sdk'] }),
  build({ ...node, entryPoints: ['src/main/preload.ts'], outfile: `${out}/preload.js`, external: ['electron'] }),
  // The hook runs once per Claude event: plain Node, no source map, nothing but fs/path/os.
  build({ ...node, sourcemap: false, entryPoints: ['src/hook/hook.ts'], outfile: `${out}/cockpit-hook.js` }),
  // The skills' deterministic steps (src/cli): copied to the data folder on start.
  build({ ...node, sourcemap: false, entryPoints: ['src/cli/main.ts'], outfile: `${out}/cockpit-cli.js`, external: ['electron'] }),
  // `npm run bundle`: the onboarding zip for a second machine (COCKPIT-3).
  build({ ...node, sourcemap: false, entryPoints: ['src/bundle/main.ts'], outfile: `${out}/cockpit-bundle.js` }),
  build({
    bundle: true,
    sourcemap: true,
    logLevel: 'warning',
    entryPoints: ['src/renderer/renderer.ts'],
    outfile: `${out}/renderer/renderer.js`,
    platform: 'browser',
    format: 'iife',
    target: 'chrome130',
  }),
]);

await Promise.all([
  // What agents know about Cockpit (NOTE-1): copied to the data folder on start.
  cp('cockpit.md', `${out}/cockpit.md`),
  cp('src/renderer/index.html', `${out}/renderer/index.html`),
  cp('src/renderer/styles.css', `${out}/renderer/styles.css`),
  cp('src/renderer/fonts.css', `${out}/renderer/fonts.css`),
  // D2: the brand kit's tokens are used as they are; styles.css builds on them.
  cp('assets/brand/tokens.css', `${out}/renderer/tokens.css`),
  cp('assets/brand/logo.svg', `${out}/renderer/logo.svg`),
  cp('assets/brand/icons', `${out}/icons`, { recursive: true }),
  ...Object.entries(fonts).map(([to, from]) => cp(`node_modules/${from}`, `${out}/renderer/fonts/${to}`)),
  cp('node_modules/@xterm/xterm/css/xterm.css', `${out}/renderer/xterm.css`),
  cp('node_modules/highlight.js/styles/github-dark.css', `${out}/renderer/hljs-dark.css`),
]);
