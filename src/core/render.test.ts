import { describe, expect, it } from 'vitest';
import { renderDoc } from './render';

describe('markdown rendering', () => {
  it('renders markdown inside a details block, so it can be folded open', () => {
    const { html } = renderDoc('<details><summary>Details</summary>\n\n- **T01** e2e. A test.\n</details>\n');
    expect(html).toContain('<details><summary>Details</summary>');
    expect(html).toContain('<li><strong>T01</strong> e2e. A test.</li>');
    expect(html).toContain('</details>');
  });

  it('shows frontmatter as metadata instead of as text', () => {
    const doc = renderDoc('---\nkey: COCKPIT-1\ntrack: feature\n---\n\n# Gate log\n');
    expect(doc.meta).toEqual([
      ['key', 'COCKPIT-1'],
      ['track', 'feature'],
    ]);
    expect(doc.html).not.toContain('key: COCKPIT-1');
    expect(doc.title).toBe('Gate log');
  });

  it('treats a leading --- without key/value lines as a normal rule', () => {
    const doc = renderDoc('---\njust text\n---\n');
    expect(doc.meta).toEqual([]);
  });

  it('gives headings ids for the outline, also when two headings have the same text', () => {
    const doc = renderDoc('# Plan\n## Details\n### Tests\n## Details\n#### Deep\n');
    expect(doc.headings).toEqual([
      { level: 1, text: 'Plan', id: 'plan' },
      { level: 2, text: 'Details', id: 'details' },
      { level: 3, text: 'Tests', id: 'tests' },
      { level: 2, text: 'Details', id: 'details-1' },
    ]);
    expect(doc.html).toContain('<h2 id="details-1">');
  });

  it('turns a mermaid code block into a diagram placeholder with its source', () => {
    const { html } = renderDoc('```mermaid\ngraph TD; A-->B\n```\n');
    expect(html).toContain('<pre class="mermaid">graph TD; A--&gt;B\n</pre>');
  });

  it('highlights code with a known language and keeps a plain block (like an ASCII diagram) as text', () => {
    const { html } = renderDoc('```ts\nconst a = 1;\n```\n\n```\n  A ── B\n```\n');
    expect(html).toContain('class="hljs language-ts"');
    expect(html).toContain('<span class="hljs-keyword">const</span>');
    expect(html).toContain('<code class="hljs">  A ── B\n</code>');
  });

  it('shows task list items as checkboxes', () => {
    const { html } = renderDoc('- [ ] open item\n- [x] done item\n');
    expect(html).toContain('<li class="task"><input type="checkbox" disabled> open item</li>');
    expect(html).toContain('<li class="task"><input type="checkbox" disabled checked> done item</li>');
  });
});

describe('source lines for change highlights', () => {
  it('marks each top-level block with its lines in the file, counting the frontmatter', () => {
    const { html } = renderDoc('---\nkey: K\n---\n# T\n\nPara\n\n```ts\nx\n```\n', { lines: true });
    expect(html).toContain('<h1 data-line="3-4" id="t">');
    expect(html).toContain('<p data-line="5-6">');
    expect(html).toContain('<pre data-line="7-10" class="code">');
  });
});
