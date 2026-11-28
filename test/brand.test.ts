import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// COCKPIT-5: static checks for the Marrow rebrand.
const ROOT = path.resolve(__dirname, '..');
const read = (...p: string[]) => readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');

describe('Marrow brand', () => {
  it('names no "Cockpit" in user-facing strings of the renderer and main process (NAME-1)', () => {
    expect(read('src', 'renderer', 'index.html')).not.toMatch(/Cockpit/);
    const files = [
      ...readdirSync(path.join(ROOT, 'src', 'renderer')).filter((f) => f.endsWith('.ts')).map((f) => path.join('src', 'renderer', f)),
      path.join('src', 'main', 'main.ts'),
    ];
    const hits: string[] = [];
    for (const f of files) {
      // String literals only: comments, type names (CockpitApi) and env vars are internals (D1).
      const code = read(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      for (const m of code.matchAll(/(['"`])(?:(?!\1)[^\\n]|\.)*\1/g)) if (/\bCockpit\b/.test(m[0])) hits.push(`${f}: ${m[0]}`);
    }
    expect(hits).toEqual([]);
  });

  it('keeps every colour literal of the stylesheet in its token block (COLOR-1)', () => {
    const css = read('src', 'renderer', 'styles.css');
    const end = css.indexOf('\n}\n', css.indexOf(':root {'));
    const rest = css.slice(end + 3).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(rest.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklch)\(|\b(?:white|black|red|blue|green|gray|grey)\b(?!-)/gi) ?? []).toEqual([]);
  });

  it('builds the app tokens on the kit file, which stays as the kit has it (D2)', () => {
    const tokens = read('assets', 'brand', 'tokens.css');
    expect(tokens).toContain('--marrow-bg-canvas: #141011;');
    const html = read('src', 'renderer', 'index.html');
    expect(html.indexOf('href="tokens.css"')).toBeGreaterThan(-1);
    expect(html.indexOf('href="tokens.css"')).toBeLessThan(html.indexOf('href="styles.css"'));
    const root = read('src', 'renderer', 'styles.css').match(/:root \{[\s\S]*?\n\}/)![0];
    // Inside the token block, hex values only where the kit has no token (none today).
    expect(root.match(/#[0-9a-f]{6}\b/gi) ?? []).toEqual([]);
  });
});
