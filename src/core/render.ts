import MarkdownIt, { type MarkdownIt as Md } from 'markdown-it';
import hljs from 'highlight.js';

export interface Heading {
  level: number;
  text: string;
  id: string;
}

export interface RenderedDoc {
  /** Unsanitized HTML. The renderer sanitizes it before showing it. */
  html: string;
  title: string | null;
  /** h1..h3, for the outline. */
  headings: Heading[];
  /** Frontmatter key/value pairs, in file order. */
  meta: Array<[string, string]>;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export function splitFrontmatter(src: string): { meta: Array<[string, string]>; body: string } {
  const m = FRONTMATTER.exec(src);
  if (!m) return { meta: [], body: src };
  const meta: Array<[string, string]> = [];
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) meta.push([kv[1], kv[2].trim()]);
  }
  // A leading `---` block without any `key: value` is a horizontal rule, not frontmatter.
  if (meta.length === 0) return { meta: [], body: src };
  return { meta, body: src.slice(m[0].length) };
}

export function slugify(text: string, used: Map<string, number>): string {
  const base =
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .trim()
      .replace(/\s+/g, '-') || 'section';
  const n = used.get(base) ?? 0;
  used.set(base, n + 1);
  return n === 0 ? base : `${base}-${n}`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function createMarkdown(): Md {
  const md: Md = new MarkdownIt({
    html: true,
    linkify: true,
    highlight(code, lang) {
      const language = lang && hljs.getLanguage(lang) ? lang : null;
      const body = language ? hljs.highlight(code, { language, ignoreIllegals: true }).value : escapeHtml(code);
      return `<pre class="code"><code class="hljs${language ? ` language-${language}` : ''}">${body}</code></pre>`;
    },
  });

  const defaultFence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const info = tokens[idx].info.trim().split(/\s+/)[0];
    const line = tokens[idx].attrGet('data-line');
    const html =
      info === 'mermaid'
        ? `<pre class="mermaid">${escapeHtml(tokens[idx].content)}</pre>\n`
        : defaultFence(tokens, idx, options, env, self);
    return line ? html.replace(/^<pre/, `<pre data-line="${line}"`) : html;
  };

  // Task lists: "- [ ] item" / "- [x] item" become disabled checkboxes.
  md.core.ruler.push('cockpit_tasks', (state) => {
    const tokens = state.tokens;
    for (let i = 2; i < tokens.length; i++) {
      const inline = tokens[i];
      if (inline.type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue;
      const first = inline.children?.[0];
      if (!first || first.type !== 'text') continue;
      const m = /^\[([ xX])\]\s+/.exec(first.content);
      if (!m) continue;
      first.content = first.content.slice(m[0].length);
      const box = new state.Token('html_inline', '', 0);
      box.content = `<input type="checkbox" disabled${m[1] === ' ' ? '' : ' checked'}> `;
      inline.children!.unshift(box);
      tokens[i - 2].attrJoin('class', 'task');
    }
  });

  return md;
}

const md = createMarkdown();

export interface RenderOptions {
  /**
   * Marks each top-level block with `data-line="start-end"` (0-based source lines of the whole
   * file, end exclusive), so changed parts can be highlighted (WS-7).
   */
  lines?: boolean;
}

export function renderDoc(src: string, opts: RenderOptions = {}): RenderedDoc {
  const { meta, body } = splitFrontmatter(src);
  const env = {};
  const tokens = md.parse(body, env);
  if (opts.lines) {
    const offset = src.slice(0, src.length - body.length).split('\n').length - 1;
    for (const t of tokens) {
      if (t.level === 0 && t.map && t.nesting !== -1 && t.type !== 'html_block') {
        t.attrSet('data-line', `${t.map[0] + offset}-${t.map[1] + offset}`);
      }
    }
  }
  const used = new Map<string, number>();
  const headings: Heading[] = [];
  let title: string | null = null;

  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i];
    if (open.type !== 'heading_open') continue;
    const inline = tokens[i + 1];
    const parts = (inline.children ?? []).filter((c) => c.type === 'text' || c.type === 'code_inline').map((c) => c.content);
    const text = (parts.join('') || inline.content).trim();
    const id = slugify(text, used);
    open.attrSet('id', id);
    const level = Number(open.tag.slice(1));
    if (level === 1 && title === null) title = text;
    if (level <= 3) headings.push({ level, text, id });
  }

  return { html: md.renderer.render(tokens, md.options, env), title, headings, meta };
}
