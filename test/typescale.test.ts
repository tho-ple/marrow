import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// One type scale: font sizes come from the --fs-* tokens, not from raw px.
const css = readFileSync(path.resolve(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8').replace(/\r\n/g, '\n');
const SCALE = { '--fs-xs': '11.5px', '--fs-sm': '12.5px', '--fs-base': '13.5px', '--fs-md': '14.5px', '--fs-lg': '17px', '--fs-xl': '22px' };

/** Raw absolute font sizes. Allowed: var(--fs-*) with a fallback, em/%, and declarations marked "type: kit" or "type: glyph". */
function rawSizes(text: string): string[] {
  const code = text.replace(/;?\s*\/\* type: (?:kit|glyph) \*\//g, ' @marked;').replace(/\/\*[\s\S]*?\*\//g, '');
  const hits: string[] = [];
  for (const m of code.matchAll(/(?<![\w-])(font(?:-size)?)\s*:\s*([^;{}]*)/g)) {
    if (m[2].includes('@marked')) continue;
    const value = m[2].replace(/var\(\s*--fs-(?:xs|sm|base|md|lg|xl)\s*(?:,[^()]*)?\)/g, '');
    if (/\d(?:px|pt|rem)\b/.test(value)) hits.push(`${m[1]}: ${m[2].trim()}`);
  }
  return hits;
}

describe('type scale', () => {
  it('defines exactly the six sizes, once each', () => {
    const defs = [...css.matchAll(/(--fs-[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]);
    expect(defs).toEqual(Object.entries(SCALE));
  });

  it('has no raw font size outside the tokens and the marked exceptions', () => {
    expect(rawSizes(css)).toEqual([]);
  });

  it('uses only tokens that exist', () => {
    const used = new Set([...css.matchAll(/var\(\s*(--fs-[\w-]+)/g)].map((m) => m[1]));
    expect([...used].filter((t) => !(t in SCALE))).toEqual([]);
  });

  it('keeps the marked exceptions to the kit’s two sizes and two symbols', () => {
    const marks = [...css.matchAll(/([^\n{}]+) \{[^}]*?\/\* type: (\w+) \*\//g)].map((m) => `${m[2]} ${m[1].trim()}`);
    expect(marks).toEqual(['glyph .chg', 'kit .pane-content', 'glyph button.x', 'kit .tool-title']);
  });

  it('would catch a raw size, and lets a token with a fallback pass', () => {
    expect(rawSizes('a { font-size: 12px; } b { font: 600 13px/1.4 var(--font); } c{font-size:11px}')).toHaveLength(3);
    expect(rawSizes('a { font-size: var(--fs-sm, 12.5px); } b { font: var(--fs-md)/1.5 var(--font); } c { font-size: 1.1em; } d { font-size: 16px; /* type: glyph */ width: 24px; } e { font-size: max(0.87em, var(--fs-xs)); }')).toEqual([]);
  });
});
