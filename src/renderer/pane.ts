import DOMPurify from 'dompurify';
import mermaid from 'mermaid';
import { buildPrompt, deleteComment, editComment, sendTarget, type Comment } from '../core/comments';
import { findCodeRefs, type Mention } from '../core/coderefs';
import { fileFingerprint, stillViewed, type Viewed } from '../core/commit';
import { diffScope, sideBySide, type DiffFile, type DiffLine } from '../core/diff';
import { autoOpen, isSpecDoc, isSpecPhase } from '../core/docsPane';
import { resolveLink } from '../core/links';
import type { WhyAnswer } from '../core/why';
import type { DiffScope, OverviewView, OpenedDoc, PaneDoc, RefQuery } from '../shared/api';
import { actions } from './actions';
import { ensureActive, phaseDone } from './board';
import { api, h } from './dom';
import { cardOf, state } from './state';
import { toast } from './ui';

mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'dark' });

/** lastDoc value for "the overview was open". */
const OVERVIEW = '#overview';
const isTask = (rel: string) => /\/task\.md$/i.test(rel);

let seq = 0;
const newId = () => `c${Date.now().toString(36)}${(seq++).toString(36)}`;

export class Pane {
  readonly el: HTMLElement;
  private title = h('div.pane-title');
  private overviewBtn = h('button.pane-overview', { text: 'Overview', title: 'Where the work item is: phases, last step, what is next, and its docs (from task.md)' });
  private diffBtn = h('button.pane-diff', { text: 'Changes', title: 'Live diff of the working tree against the work item’s base, with what the docs say about each file' });
  private specLabel = h('span.pane-spec', { text: 'spec.md', title: 'In the spec phase the pane shows the spec; the overview comes once the spec is done' });
  private specDoneBtn = h('button.mini.pane-spec-done', { text: '✓ spec done', title: 'Mark the spec phase done; the pane then shows the overview' });
  private scroll = h('div.pane-scroll');
  private content = h('article.pane-content');
  private tray = h('div.pane-tray');
  private selBtn = h('button.sel-btn.hidden', { text: '💬 Comment' });
  private whyBtn = h('button.why-btn.hidden', { text: 'why?', title: 'Which requirement and acceptance criterion this belongs to' });
  private pop = h('div.pane-pop.hidden');

  item: string | null = null;
  rel: string | null = null;
  mode: 'doc' | 'diff' | 'overview' = 'overview';
  diffLayout: 'inline' | 'side' = 'inline';
  lastInteraction: number | null = null;
  /** Spec phase: the pane shows spec.md only (see isSpecPhase). */
  specMode = false;
  private docs: PaneDoc[] = [];
  private lastDoc = new Map<string, string>();
  private comments = new Map<string, Comment[]>();
  private load = 0;
  private whyTarget: HTMLElement | null = null;
  /** The diff scope I picked; null: Cockpit picks (the next commit when there is one). */
  private diffWant: DiffScope | null = null;
  private startDiff: string | null = null;
  /** The proposed-commit box per work item, kept so a typed message survives live refreshes. */
  private commits = new Map<string, { el: HTMLElement; msg: HTMLTextAreaElement; head: HTMLElement; info: HTMLElement; edited: boolean }>();

  constructor() {
    this.scroll.append(this.content);
    this.el = h(
      'aside.pane',
      {},
      h('header.pane-head', {}, this.title, h('nav.pane-tabs', {}, this.overviewBtn, this.diffBtn), this.specLabel, h('span.spacer'), this.specDoneBtn),
      this.scroll,
      this.tray,
      this.selBtn,
      this.whyBtn,
      this.pop,
    );
    const touch = () => (this.lastInteraction = Date.now());
    this.scroll.addEventListener('scroll', touch, { passive: true });
    this.el.addEventListener('mousedown', touch);
    this.el.addEventListener('keydown', touch);
    this.diffBtn.addEventListener('click', () => void (this.mode === 'diff' ? this.openOverview() : this.openDiff()));
    this.overviewBtn.addEventListener('click', () => void this.openOverview());
    this.specDoneBtn.addEventListener('click', () => {
      const card = this.item ? cardOf(this.item) : undefined;
      if (card) void phaseDone(card);
    });
    this.content.addEventListener('click', (e) => this.onClick(e));
    this.content.addEventListener('mouseup', () => setTimeout(() => this.onSelect(), 0));
    this.content.addEventListener('mouseover', (e) => this.onHover(e));
    this.scroll.addEventListener('scroll', () => {
      this.selBtn.classList.add('hidden');
      this.placeWhy();
    });
    this.selBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.selBtn.addEventListener('click', () => this.commentOnSelection());
    this.whyBtn.addEventListener('click', () => void this.askWhy());
    document.addEventListener('mousedown', (e) => {
      if (!this.pop.contains(e.target as Node) && e.target !== this.whyBtn) this.pop.classList.add('hidden');
    });
  }

  // ---------- which work item ----------

  async show(item: string | null): Promise<void> {
    if (item === this.item) {
      if (item) await this.syncPhase();
      return;
    }
    await this.leaveDoc();
    api.watchDiff(null);
    this.item = item;
    this.diffWant = null;
    this.rel = null;
    this.mode = 'overview';
    this.el.classList.toggle('hidden', !item);
    if (!item) return;
    const card = cardOf(item);
    this.title.replaceChildren(h('strong', { text: card?.key ?? '' }), ' ', h('span', { text: card?.title ?? '' }));
    this.specMode = isSpecPhase(card?.phase);
    await this.refreshList();
    await this.openStart();
    this.renderTray();
  }

  /** Open the diff of this work item: now if it's shown, else as soon as it is (a proposed commit's "Review"). */
  openDiffFor(item: string): void {
    if (this.item === item) void this.openDiff();
    else this.startDiff = item;
  }

  /** In the spec phase the spec; otherwise where I left this work item, the overview the first time. */
  private async openStart(): Promise<void> {
    if (!this.item) return;
    if (this.startDiff === this.item) {
      this.startDiff = null;
      return this.openDiff();
    }
    if (this.specMode) return this.openDoc(this.specRel());
    const start = this.lastDoc.get(this.item);
    const doc = start && start !== OVERVIEW ? this.docs.find((d) => d.rel === start) : undefined;
    if (doc) await this.openDoc(doc.rel);
    else await this.openOverview();
  }

  private specRel(): string | null {
    return this.docs.find((d) => isSpecDoc(d.rel))?.rel ?? null;
  }

  /** The board moved on (or back): leaving the spec phase switches the pane to the overview. */
  async syncPhase(): Promise<void> {
    if (!this.item) return;
    const spec = isSpecPhase(cardOf(this.item)?.phase);
    await this.refreshList();
    if (spec === this.specMode) return;
    await this.leaveDoc();
    if (this.mode === 'diff') api.watchDiff(null);
    this.specMode = spec;
    this.mode = 'overview';
    if (spec) await this.openDoc(this.specRel());
    else await this.openOverview();
  }

  private async refreshList(): Promise<void> {
    if (!this.item) return;
    this.docs = await api.paneDocs(this.item);
    this.renderList();
  }

  /** Two tabs, Overview and Changes; in the spec phase only the spec. */
  private renderList(): void {
    this.overviewBtn.classList.toggle('hidden', this.specMode);
    this.diffBtn.classList.toggle('hidden', this.specMode);
    this.specLabel.classList.toggle('hidden', !this.specMode);
    this.specDoneBtn.classList.toggle('hidden', !this.specMode || !this.item || !cardOf(this.item));
    this.diffBtn.classList.toggle('active', this.mode === 'diff');
    this.overviewBtn.classList.toggle('active', this.mode === 'overview');
  }

  /** A button that opens a doc, with the mark when it changed since I last read it (WS-7). */
  private docButton(rel: string, text: string, stop = false): HTMLElement {
    const changed = this.docs.find((d) => d.rel === rel)?.changed ?? false;
    return h(
      'button.mini.doc-link',
      {
        class: changed ? 'changed' : '',
        'data-rel': rel,
        title: changed ? `${rel} · changed since I last read it` : `Open ${rel}`,
        onclick: (e: MouseEvent) => {
          if (stop) e.preventDefault();
          void this.openDoc(rel);
        },
      },
      text,
      changed ? h('span.chg', { text: '●' }) : null,
    );
  }

  /** Closing a doc stores what I read, so the next change can be shown (WS-7). */
  async leaveDoc(): Promise<void> {
    if (this.item && this.rel && this.mode === 'doc') await api.markRead(this.item, this.rel);
  }

  // ---------- docs ----------

  async openDoc(rel: string | null, keep = false): Promise<void> {
    if (!this.item) return;
    if (this.mode === 'diff') api.watchDiff(null);
    if (this.mode !== 'doc') keep = false;
    if (!keep && rel !== this.rel) await this.leaveDoc();
    const n = ++this.load;
    this.mode = 'doc';
    if (!rel) {
      this.rel = null;
      this.content.replaceChildren(h('p.empty', { text: this.specMode ? 'No spec.md yet. It appears here as soon as the spec step writes it.' : 'No docs in this work item yet. They appear here as soon as a step writes them.' }));
      this.renderList();
      return;
    }
    const doc = await api.readDoc(this.item, rel);
    if (n !== this.load) return;
    if (!doc) {
      this.content.replaceChildren(h('p.empty', { text: `Can't open ${rel}.` }));
      return;
    }
    const sameDoc = keep && rel === this.rel;
    const top = sameDoc ? this.scroll.scrollTop : 0;
    const openDetails = sameDoc ? [...this.content.querySelectorAll('details')].map((d) => d.open) : null;
    this.rel = rel;
    if (!this.specMode) this.lastDoc.set(this.item, rel);
    this.renderDoc(doc);
    if (openDetails) this.content.querySelectorAll('details').forEach((d, i) => (d.open = openDetails[i] ?? d.open));
    this.renderList();
    await this.renderMermaid();
    if (n !== this.load) return;
    this.scroll.scrollTop = top;
    await this.linkCode(this.content.querySelector<HTMLElement>('.markdown'), n);
  }

  /** Opens a doc at a source line (0-based) and flashes the block there. */
  async openDocAt(rel: string, line: number): Promise<void> {
    await this.openDoc(rel);
    let best: HTMLElement | null = null;
    for (const el of this.content.querySelectorAll<HTMLElement>('.markdown [data-line]')) {
      const [s, e] = (el.dataset.line ?? '').split('-').map(Number);
      if (s <= line && line < e) best = el;
    }
    if (!best) return;
    for (let p = best.parentElement; p; p = p.parentElement) if (p instanceof HTMLDetailsElement) p.open = true;
    const target = best;
    target.scrollIntoView({ block: 'center' });
    target.classList.add('flash');
    setTimeout(() => target.classList.remove('flash'), 1800);
  }

  // ---------- code links: doc -> editor in one click ----------

  /** Turns code references like `src/x.ts › name` into links that open the file in the editor. */
  private async linkCode(root: HTMLElement | null, n: number): Promise<void> {
    if (!root || !this.item) return;
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (t) => (t.parentElement?.closest('a, pre.mermaid, svg') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let t = walker.nextNode(); t; t = walker.nextNode()) nodes.push(t as Text);
    const found = nodes.map((t) => ({ t, refs: findCodeRefs(t.data) })).filter((x) => x.refs.length > 0);
    if (found.length === 0) return;
    const queries: RefQuery[] = found.flatMap((x) => x.refs.map((r) => ({ path: r.path, symbol: r.symbol, line: r.line })));
    const [resolved, editor] = await Promise.all([api.resolveRefs(this.item, queries), api.editorName()]);
    if (n !== this.load) return;
    let i = 0;
    for (const { t, refs } of found) {
      const frag = document.createDocumentFragment();
      let at = 0;
      for (const r of refs) {
        const hit = resolved[i++];
        if (!hit) continue;
        frag.append(t.data.slice(at, r.start));
        frag.append(
          h('a.coderef', {
            href: '#',
            'data-rel': hit.rel,
            'data-line': hit.line ?? '',
            title: `Open in ${editor ?? 'the editor'}: ${hit.rel}${hit.line ? `:${hit.line}` : ''}`,
            text: t.data.slice(r.start, r.end),
          }),
        );
        at = r.end;
      }
      if (at === 0) continue;
      frag.append(t.data.slice(at));
      t.replaceWith(frag);
    }
  }

  private openCode(rel: string, line: number | null): void {
    if (this.item && rel) void api.openInEditor(this.item, rel, line);
  }

  // ---------- overview (task.md at a glance) ----------

  async openOverview(keep = false): Promise<void> {
    if (!this.item) return;
    if (this.mode === 'diff') api.watchDiff(null);
    if (this.mode === 'doc') await this.leaveDoc();
    keep = keep && this.mode === 'overview';
    const n = ++this.load;
    this.mode = 'overview';
    this.lastDoc.set(this.item, OVERVIEW);
    this.renderList();
    const o = await api.overview(this.item);
    if (n !== this.load || this.mode !== 'overview') return;
    if (!o) {
      this.content.replaceChildren(h('p.empty', { text: 'This work item has no task.md.' }));
      return;
    }
    const top = keep ? this.scroll.scrollTop : 0;
    const openPhases = keep ? new Set([...this.content.querySelectorAll<HTMLDetailsElement>('details.ov-phase[open]')].map((d) => d.dataset.phase)) : null;
    this.renderOverview(o, openPhases);
    this.scroll.scrollTop = top;
    await this.linkCode(this.content.querySelector<HTMLElement>('.ov'), n);
  }

  private renderOverview(o: OverviewView, openPhases: Set<string | undefined> | null): void {
    const f = o.front;
    const cur = o.phases.find((p) => p.state === 'current');
    const done = o.phases.filter((p) => p.state === 'done' || p.state === 'skipped').length;
    const card = this.item ? cardOf(this.item) : undefined;
    const live = card?.sessions ?? [];

    const nextButtons: HTMLElement[] = [];
    if (card && o.next) {
      if (o.next.kind === 'skill') nextButtons.push(h('button.mini.primary', { text: `start ${o.next.command}`, onclick: async () => (await ensureActive(card)) && actions.opened(await api.startStep(card.id)) }));
      if (o.next.kind === 'tool') nextButtons.push(h('button.mini.primary', { text: `run ${o.next.command}`, onclick: async () => (await ensureActive(card)) && actions.opened(await api.runTool(card.id)) }));
      if (o.next.kind !== 'done' && o.next.kind !== 'unknown') nextButtons.push(h('button.mini', { text: `✓ ${f.phase} done`, onclick: () => void phaseDone(card) }));
    }
    const sanitized = (html: string) => {
      const d = h('div.markdown.small-md');
      d.innerHTML = DOMPurify.sanitize(html);
      return d;
    };

    const now = h(
      'section.ov-now',
      {},
      h(
        'div.ov-now-head',
        {},
        h('span.ov-label', { text: 'Now' }),
        h('strong.ov-phase-name', { text: o.allDone ? 'all phases done' : (cur?.id ?? f.phase) }),
        h('span.muted', { text: `${done}/${o.phases.length} phases done` }),
        o.waiting ? h('span.tag.wait', { text: 'waiting for you' }) : null,
        live.length ? h('span.tag.live', { text: `${live.length} live session${live.length === 1 ? '' : 's'}` }) : null,
      ),
      o.latest ? h('div.ov-latest', {}, h('span.muted.small', { text: `last: ${o.latest.date}${o.latest.phase ? ` · ${o.latest.phase}` : ''}` }), h('div', { text: o.latest.text })) : null,
      o.next || nextButtons.length ? h('div.ov-next', {}, h('span.next-label', { text: o.next?.label ?? '' }), h('span.next-actions', {}, nextButtons)) : null,
      o.handoff && (o.handoff.next || o.handoff.open)
        ? h(
            'div.ov-handoff',
            {},
            h('div.ov-sub', {}, 'From ', h('a', { href: '#', 'data-jump-doc': o.handoff.rel, 'data-jump-line': '0', text: 'handoff.md' })),
            o.handoff.next ? h('div', {}, h('div.ov-sub2', { text: 'Next' }), sanitized(o.handoff.next)) : null,
            o.handoff.open ? h('div', {}, h('div.ov-sub2', { text: 'Open questions' }), sanitized(o.handoff.open)) : null,
          )
        : null,
    );

    const mark = { done: '✓', skipped: '↷', current: '●', todo: '○' } as const;
    const entry = (e: OverviewView['phases'][number]['entries'][number]) =>
      h('li', {}, h('span.ov-date', { text: e.date }), e.outcome ? h('span.tag', { class: `o-${e.outcome}`, text: e.outcome }) : null, h('span.ov-text', { text: e.text || '·' }));

    const phases = h(
      'ol.ov-phases',
      {},
      o.phases.map((p) => {
        const last = p.entries[p.entries.length - 1];
        const open = openPhases ? openPhases.has(p.id) : p.state === 'current';
        const det = h(
          'details.ov-phase',
          { class: `st-${p.state}`, 'data-phase': p.id },
          h(
            'summary',
            {},
            h('span.ov-mark', { text: mark[p.state] }),
            h('span.ov-pname', { text: p.id }),
            p.doc ? this.docButton(p.doc, p.doc.split('/').pop()!, true) : null,
            h('span.spacer'),
            p.entries.length ? h('span.muted.small', { text: `${p.entries.length} entr${p.entries.length === 1 ? 'y' : 'ies'}${last?.date ? ` · ${last.date}` : ''}` }) : h('span.muted.small', { text: p.state === 'todo' ? '' : 'no log' }),
          ),
          p.entries.length ? h('ul.ov-log', {}, p.entries.map(entry)) : h('p.muted.small', { text: 'Nothing logged for this phase.' }),
        );
        det.open = open && p.entries.length > 0;
        return h('li', {}, det);
      }),
    );

    const other = o.other.length
      ? h('details.ov-phase.ov-other', { 'data-phase': '#other' }, h('summary', {}, h('span.ov-mark', { text: '·' }), h('span.ov-pname', { text: 'outside the phases' }), h('span.spacer'), h('span.muted.small', { text: `${o.other.length}` })), h('ul.ov-log', {}, o.other.map(entry)))
      : null;
    if (other && openPhases?.has('#other')) (other as HTMLDetailsElement).open = true;

    // What the work item is about. Not every item runs the full workflow, so without a spec the
    // ticket stands in, and the view says so.
    const b = o.brief;
    const fromLink = (rel: string) => h('a', { href: '#', 'data-jump-doc': rel, 'data-jump-line': '0', text: rel.split('/').pop()! });
    const whatBody = b.summaryHtml ? sanitized(b.summaryHtml) : null;
    if (whatBody) whatBody.classList.add('ov-what-body');
    const what = h(
      'section.ov-what',
      { 'data-source': b.source },
      h(
        'div.ov-what-head',
        {},
        h('span.ov-label', { text: 'What it is' }),
        b.rel
          ? h('span.ov-sub', {}, 'from ', fromLink(b.rel), b.source === 'spec' ? ` · ${b.requirements ?? 0} requirements` : '')
          : null,
        b.source === 'ticket' ? h('span.tag.nospec', { text: 'no spec written', title: 'Fine for items that skip the spec; the ticket stands in.' }) : null,
      ),
      whatBody,
      b.criteriaHtml ? h('div.ov-criteria', {}, h('div.ov-sub2', { text: 'Acceptance criteria' }), sanitized(b.criteriaHtml)) : null,
      b.source === 'none' ? h('p.muted.small', { text: 'No spec.md and no ticket.md yet: the docs below and the log are all there is.' }) : null,
    );
    if (whatBody) {
      // Long tickets fold; one click shows all.
      requestAnimationFrame(() => {
        if (whatBody.scrollHeight <= 190) return;
        whatBody.classList.add('clamped');
        const more = h('button.mini.ov-more', { text: 'show all' });
        more.onclick = () => {
          const clamped = whatBody.classList.toggle('clamped');
          more.textContent = clamped ? 'show all' : 'show less';
        };
        whatBody.after(more);
      });
    }

    const gists = o.gists;
    const taskRel = o.docs.find(isTask);
    this.content.replaceChildren(
      h(
        'div.ov',
        {},
        h('h1.ov-title', {}, h('span.key', { text: f.key }), ' ', f.title),
        h('div.ov-meta', {}, h('span', { text: `track ${f.track}` }), f.branch ? h('span', { text: `branch ${f.branch} → ${f.base}` }) : null, h('span.muted', { text: o.repo })),
        what,
        now,
        h('h2.ov-h', { text: 'Phases' }),
        phases,
        other,
        gists.length
          ? h(
              'div.ov-docs',
              {},
              h('h2.ov-h', { text: 'Docs' }),
              h(
                'ul.ov-doclist',
                {},
                gists.map((g) =>
                  h(
                    'li',
                    {},
                    this.docButton(g.rel, g.name.replace(/\.md$/i, '')),
                    h('div.ov-gist', {}, h('span.ov-gist-title', { text: g.title }), g.gist ? h('span.muted', { text: g.gist }) : null),
                  ),
                ),
              ),
            )
          : null,
        taskRel ? h('p.muted.small', {}, h('a', { href: '#', 'data-jump-doc': taskRel, 'data-jump-line': '0', text: 'task.md as written' })) : null,
      ),
    );
  }

  private renderDoc(doc: OpenedDoc): void {
    const body = h('div.markdown');
    body.innerHTML = DOMPurify.sanitize(doc.html);
    const meta = doc.meta.length
      ? h(
          'dl.meta',
          {},
          doc.meta.map(([k, v]) => h('div', {}, h('dt', { text: k }), h('dd', { text: v }))),
        )
      : null;
    const changed = new Set(doc.changedLines);
    let marked = 0;
    if (changed.size > 0) {
      for (const el of body.querySelectorAll<HTMLElement>('[data-line]')) {
        const [s, e] = (el.dataset.line ?? '').split('-').map(Number);
        for (let l = s; l < e; l++) {
          if (changed.has(l)) {
            el.classList.add('changed');
            marked++;
            for (let p = el.parentElement; p && p !== body; p = p.parentElement) if (p instanceof HTMLDetailsElement) p.classList.add('has-changed');
            break;
          }
        }
      }
    }
    const note = marked > 0 ? h('p.changed-note', { text: `Changed since you last read it: ${marked} part${marked === 1 ? '' : 's'} highlighted.` }) : null;
    const path = this.specMode
      ? h('p.path', {}, h('span', { text: doc.rel }), this.sizeTag(doc))
      : h('p.path', {}, h('a.back', { href: '#', 'data-back': '', title: 'Back to the overview', text: '← Overview' }), h('span', { text: ` · ${doc.rel}` }), this.sizeTag(doc));
    this.content.replaceChildren(...([path, note, meta, body].filter(Boolean) as HTMLElement[]));
  }

  /** Lines and approx. tokens; spec.md and testplan.md also show their budget and warn over it (COCKPIT-3). */
  private sizeTag(doc: OpenedDoc): HTMLElement {
    const { lines, tokens, budget, over } = doc.size;
    const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
    const text = `${lines} lines · ~${fmt(tokens)}${budget ? ` / ${fmt(budget)}` : ''} tokens${over ? ' · over budget' : ''}`;
    const title = budget
      ? over
        ? `About ${tokens} tokens, budget ${budget}. The agent re-reads this doc in later phases and sessions, so every extra line is paid again. Cut prose, keep the IDs, paths and Done when: lines.`
        : `About ${tokens} tokens of a ${budget} budget. The agent re-reads this doc in later phases and sessions.`
      : `About ${tokens} tokens (characters / 4)`;
    return h('span.doc-size', { class: over ? 'over' : '', title, text });
  }

  private async renderMermaid(): Promise<void> {
    const nodes = [...this.content.querySelectorAll<HTMLElement>('pre.mermaid')];
    if (nodes.length === 0) return;
    try {
      await mermaid.run({ nodes, suppressErrors: true });
    } catch (err) {
      console.error('mermaid', err);
    }
  }

  private onClick(e: MouseEvent): void {
    const target = e.target as HTMLElement;
    const code = target.closest<HTMLElement>('a.coderef');
    if (code) {
      e.preventDefault();
      this.openCode(code.dataset.rel ?? '', Number(code.dataset.line) || null);
      return;
    }
    if (target.closest('[data-back]')) {
      e.preventDefault();
      void this.openOverview();
      return;
    }
    const jump = target.closest<HTMLElement>('[data-jump-doc]');
    if (jump) {
      e.preventDefault();
      void this.openDocAt(jump.dataset.jumpDoc!, Number(jump.dataset.jumpLine) || 0);
      return;
    }
    const a = target.closest('a');
    if (a && this.rel && this.item && this.mode === 'doc') {
      e.preventDefault();
      const t = resolveLink(this.rel, a.getAttribute('href') ?? '');
      if (t.kind === 'anchor') this.content.querySelector(`#${CSS.escape(t.id)}`)?.scrollIntoView({ block: 'start' });
      else if (t.kind === 'external') void api.openExternal(t.url);
      else if (t.kind === 'doc') {
        if (this.specMode && !isSpecDoc(t.rel)) toast('Other docs open from the overview once the spec is done.');
        else void this.openDoc(t.rel);
      }
      else if (t.kind === 'file') this.openCode(t.rel, null);
      return;
    }
    if (this.mode !== 'diff') return;
    const cmt = target.closest<HTMLElement>('button.cmt');
    if (cmt) return this.commentOnDiffLine(cmt);
    const open = target.closest<HTMLElement>('[data-open-file]');
    if (open) {
      e.preventDefault();
      return this.openCode(open.dataset.openFile ?? '', Number(open.dataset.openLine) || null);
    }
    const num = target.closest<HTMLElement>('.ln[data-line]');
    if (num) this.openCode(num.dataset.file ?? '', Number(num.dataset.line) || null);
  }

  /** Doc written or changed by a step (WS-6). */
  async onDocEvent(item: string, rel: string): Promise<void> {
    if (item !== this.item) return;
    const card = cardOf(item);
    const decision = autoOpen(rel, card?.key ?? null, this.lastInteraction, Date.now());
    if (decision === 'ignore') return;
    await this.refreshList();
    if (this.specMode) {
      // Only the spec is shown in the spec phase; other docs wait for the overview.
      if (isSpecDoc(rel)) await this.openDoc(rel, rel === this.rel);
      return;
    }
    if (this.mode === 'diff') return;
    // task.md feeds the overview; it never pushes itself into view as a doc.
    if (isTask(rel) || /\/handoff\.md$/i.test(rel)) {
      if (this.mode === 'overview') await this.openOverview(true);
      else if (rel === this.rel) await this.openDoc(rel, true);
      return;
    }
    if (decision === 'show' && rel !== this.rel) await this.openDoc(rel);
    else if (rel === this.rel) await this.openDoc(rel, true);
  }

  // ---------- comments (WS-8) ----------

  private headingBefore(node: Node): string | null {
    let found: string | null = null;
    for (const hd of this.content.querySelectorAll('h1, h2, h3, h4')) {
      if (hd.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING || hd.contains(node)) found = hd.textContent?.trim() ?? null;
    }
    return found;
  }

  private onSelect(): void {
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? '';
    if (!sel || !text || this.mode !== 'doc' || !this.content.contains(sel.anchorNode)) {
      this.selBtn.classList.add('hidden');
      return;
    }
    const r = sel.getRangeAt(0).getBoundingClientRect();
    const box = this.el.getBoundingClientRect();
    this.selBtn.style.left = `${Math.min(Math.max(r.left - box.left + r.width / 2 - 50, 8), box.width - 120)}px`;
    this.selBtn.style.top = `${r.top - box.top - 34}px`;
    this.selBtn.classList.remove('hidden');
  }

  private commentOnSelection(): void {
    const sel = window.getSelection();
    if (!sel || !this.item || !this.rel) return;
    const quote = sel.toString().trim();
    const heading = sel.anchorNode ? this.headingBefore(sel.anchorNode) : null;
    const file = this.rel.split('/').pop() ?? this.rel;
    this.selBtn.classList.add('hidden');
    this.editor(`${file}${heading ? ` › ${heading}` : ''}`, quote, (text) => this.addComment({ id: newId(), kind: 'doc', file, heading, quote, text }));
  }

  private commentOnDiffLine(num: HTMLElement): void {
    const file = num.dataset.file ?? '';
    const line = Number(num.dataset.line);
    const lineText = num.dataset.text ?? '';
    this.editor(`${file}:${line}`, lineText, (text) => this.addComment({ id: newId(), kind: 'diff', file, line, lineText, text }));
  }

  private editor(where: string, quote: string, add: (text: string) => void): void {
    const ta = h('textarea', { rows: 3, placeholder: 'My comment… (Ctrl+Enter adds it)' });
    const done = () => {
      if (ta.value.trim()) add(ta.value);
      this.pop.classList.add('hidden');
    };
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.ctrlKey) done();
      if (e.key === 'Escape') this.pop.classList.add('hidden');
    });
    this.pop.replaceChildren(
      h('div.pop-where', { text: where }),
      h('blockquote', { text: quote.length > 300 ? `${quote.slice(0, 300)}…` : quote }),
      ta,
      h('div.actions', {}, h('button', { text: 'Cancel', onclick: () => this.pop.classList.add('hidden') }), h('button.primary', { text: 'Add comment', onclick: done })),
    );
    this.pop.className = 'pane-pop editor';
    this.pop.style.left = '';
    this.pop.style.top = '';
    ta.focus();
  }

  private addComment(c: Comment): void {
    if (!this.item) return;
    this.comments.set(this.item, [...(this.comments.get(this.item) ?? []), c]);
    this.renderTray();
  }

  private renderTray(): void {
    const list = this.item ? (this.comments.get(this.item) ?? []) : [];
    this.tray.classList.toggle('hidden', list.length === 0);
    if (list.length === 0) {
      this.tray.replaceChildren();
      return;
    }
    const item = this.item!;
    const set = (next: Comment[]) => {
      this.comments.set(item, next);
      this.renderTray();
    };
    this.tray.replaceChildren(
      h(
        'div.tray-head',
        {},
        h('strong', { text: `${list.length} comment${list.length === 1 ? '' : 's'}` }),
        h('span.muted', { text: ' · sent together as one prompt' }),
        h('span.spacer'),
        h('button.link', { text: 'clear', onclick: () => set([]) }),
        h('button.primary', { text: 'Send', title: 'Send all comments to this work item’s session', onclick: () => void this.send() }),
      ),
      h(
        'ul.tray-list',
        {},
        list.map((c) => {
          const ta = h('textarea', { rows: 1, text: c.text });
          ta.value = c.text;
          ta.addEventListener('input', () => this.comments.set(item, editComment(this.comments.get(item) ?? [], c.id, ta.value)));
          return h(
            'li',
            {},
            h('div.c-where', { text: c.kind === 'doc' ? `${c.file}${c.heading ? ` › ${c.heading}` : ''}` : `${c.file}:${c.line}` }),
            h('div.c-quote', { text: c.kind === 'doc' ? c.quote : c.lineText }),
            h('div.c-edit', {}, ta, h('button.x', { title: 'Delete comment', text: '×', onclick: () => set(deleteComment(this.comments.get(item) ?? [], c.id)) })),
          );
        }),
      ),
    );
  }

  private async send(): Promise<void> {
    if (!this.item) return;
    const list = this.comments.get(this.item) ?? [];
    if (list.length === 0) return;
    const card = cardOf(this.item);
    const prompt = buildPrompt(list);
    const own = new Map((card?.sessions ?? []).filter((s) => s.tab).map((s) => [s.id, s.tab!]));
    const target = sendTarget(state.focusOrder, own, card?.repo ?? '');
    if (target.kind === 'session') {
      await api.sendPrompt(target.tab, prompt);
      actions.activate(target.tab);
      toast(`Sent ${list.length} comment${list.length === 1 ? '' : 's'} to the session.`);
    } else {
      actions.opened(await api.startStep(this.item, prompt));
      toast('No live session: started a step with your comments.');
    }
    this.comments.set(this.item, []);
    this.renderTray();
  }

  // ---------- why? (WS-4) ----------

  private onHover(e: MouseEvent): void {
    if (this.mode !== 'doc' || !this.rel || !/\/(spec|testplan)\.md$/i.test(this.rel)) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('.markdown li, .markdown p, .markdown td');
    if (!el || el === this.whyTarget) return;
    this.whyTarget = el;
    this.placeWhy();
  }

  /** Keeps the "why?" button next to its line, also while the pane scrolls. */
  private placeWhy(): void {
    const el = this.whyTarget;
    if (!el || !el.isConnected || this.mode !== 'doc') {
      this.whyBtn.classList.add('hidden');
      return;
    }
    const r = el.getBoundingClientRect();
    const box = this.el.getBoundingClientRect();
    const view = this.scroll.getBoundingClientRect();
    const visible = r.bottom > view.top && r.top < view.bottom - 20;
    this.whyBtn.style.top = `${Math.max(r.top, view.top) - box.top + 2}px`;
    this.whyBtn.style.left = `${Math.min(r.right - box.left + 4, box.width - 52)}px`;
    this.whyBtn.classList.toggle('hidden', !visible);
  }

  private async askWhy(): Promise<void> {
    const el = this.whyTarget;
    if (!el || !this.item || !this.rel) return;
    const own = [...el.childNodes].filter((n) => !(n instanceof HTMLUListElement || n instanceof HTMLOListElement));
    const line = own.map((n) => n.textContent ?? '').join(' ').replace(/\s+/g, ' ').trim().slice(0, 400);
    const section = this.headingBefore(el);
    const a = await api.why(this.item, this.rel, line, section);
    this.renderWhy(a, el);
  }

  private renderWhy(a: WhyAnswer | null, el: HTMLElement): void {
    const parts: HTMLElement[] = [];
    if (!a || a.match === 'none' || a.items.length === 0) parts.push(h('p', { text: 'No requirement found for this line in spec.md.' }));
    else {
      if (a.match === 'section') parts.push(h('p.muted', { text: 'Not traced to one requirement: these are the requirements of this part.' }));
      if (a.match === 'words') parts.push(h('p.muted', { text: 'Matched by its words.' }));
      for (const it of a.items) {
        parts.push(
          h(
            'div.why-item',
            {},
            h('div', {}, h('strong', { text: it.req.id }), ' ', it.req.doneWhen ? h('span', {}, h('em', { text: 'Done when: ' }), it.req.doneWhen) : h('span', { text: it.req.text })),
            it.serves.length
              ? h('div.why-serves', {}, 'serves ', it.serves.map((s, i) => [i ? ', ' : '', h('strong', { text: s.id }), s.text && !s.id.startsWith('vision') ? ` (${s.text})` : '']))
              : h('div.why-serves.muted', { text: 'not in the acceptance criteria map' }),
            it.tests.length ? h('div.why-tests', {}, 'tested by ', it.tests.map((t, i) => [i ? ', ' : '', h('strong', { text: t.id }), ` ${t.level}`])) : null,
          ),
        );
      }
      if (a.tests.length) {
        parts.push(h('div.why-how', {}, h('strong', { text: 'How it’s tested' }), h('ul', {}, a.tests.map((t) => h('li', {}, h('strong', { text: `${t.id} ` }), h('em', { text: `${t.level}. ` }), t.text)))));
      }
    }
    this.pop.replaceChildren(h('div.pop-where', { text: 'why?' }), ...parts);
    this.pop.className = 'pane-pop why';
    const r = el.getBoundingClientRect();
    const box = this.el.getBoundingClientRect();
    this.pop.style.top = `${Math.min(r.bottom - box.top + 4, box.height - 260)}px`;
    this.pop.style.left = '';
  }

  // ---------- diff (WS-2, WS-3) ----------

  async openDiff(): Promise<void> {
    if (!this.item) return;
    await this.leaveDoc();
    this.mode = 'diff';
    this.renderList();
    api.watchDiff(this.item);
    await this.renderDiff();
  }

  async onDiffChanged(item: string): Promise<void> {
    if (item === this.item && this.mode === 'diff') await this.renderDiff(true);
  }

  private async renderDiff(keep = false): Promise<void> {
    if (!this.item) return;
    const n = ++this.load;
    const item = this.item;
    const d = await api.diff(item, this.diffWant ?? undefined);
    if (n !== this.load || this.mode !== 'diff') return;
    const top = keep ? this.scroll.scrollTop : 0;
    // Ticks hold only while the file's diff is what I ticked.
    const viewed = stillViewed(this.viewedOf(item, d.scope), d.files);
    this.saveViewed(item, d.scope, viewed);
    const nViewed = Object.keys(viewed).length;
    // Files start collapsed; on a live refresh keep open whichever ones the user expanded.
    const opened = keep ? new Set([...this.content.querySelectorAll<HTMLDetailsElement>('details.dfile[open]')].map((x) => x.dataset.path)) : new Set<string | undefined>();
    const explained = d.files.filter((f) => d.mentions[f.path]?.length);
    const loose = d.files.filter((f) => !d.mentions[f.path]?.length);
    const layoutBtn = (l: 'inline' | 'side', text: string) =>
      h('button', {
        class: this.diffLayout === l ? 'active' : '',
        text,
        onclick: () => {
          this.diffLayout = l;
          void this.renderDiff(true);
        },
      });
    const scope = diffScope(d.base, d.ahead, d.scope);
    const scopeBtn = (s: DiffScope, text: string, title: string) =>
      h('button', {
        class: d.scope === s ? 'active' : '',
        text,
        title,
        'data-scope': s,
        onclick: () => {
          this.diffWant = s;
          void this.renderDiff();
        },
      });
    // The two views only differ when something is uncommitted and the branch has commits of its own.
    const scopes =
      d.pending > 0 && d.ahead > 0
        ? h('span.seg-group', {}, scopeBtn('next', 'next commit', 'Only what isn’t committed yet: what the commit takes'), scopeBtn('branch', 'whole branch', `Everything on the branch vs ${d.base}`))
        : null;
    const bar = h(
      'div.diff-bar',
      {},
      h('strong.diff-scope', { text: scope.title }),
      h('span', { text: ` · ${d.files.length} file${d.files.length === 1 ? '' : 's'}` }),
      d.files.length ? h('span.muted', { text: ` · ${explained.length} in the docs, ${loose.length} not` }) : null,
      d.files.length ? h('span.dviewed-count', { text: ` · ${nViewed} of ${d.files.length} viewed` }) : null,
      h('span.spacer'),
      scopes,
      layoutBtn('inline', 'inline'),
      layoutBtn('side', 'side by side'),
    );
    const group = (title: string, hint: string, files: DiffFile[], cls: string) =>
      files.length
        ? [
            h('div.dgroup', { class: cls }, h('strong', { text: `${title} · ${files.length}` }), h('span.muted.small', { text: hint })),
            // A viewed file stays folded, so what's left to look at stands out.
            ...files.map((f) => this.renderDiffFile(f, opened.has(f.path) && !viewed[f.path], d.mentions[f.path] ?? [], !!viewed[f.path], d.scope)),
          ]
        : [];
    this.content.replaceChildren(
      ...(d.pending > 0 ? [this.commitBox(item, d.pending)] : []),
      bar,
      h('p.diff-scope-detail.muted.small', { text: scope.detail }),
      ...(d.note ? [h('p.muted', { text: d.note })] : []),
      ...(d.files.length === 0 ? [h('p.empty', { text: d.ahead > 0 ? 'No changes.' : 'Nothing uncommitted: the working tree matches the last commit.' })] : []),
      ...group('Explained in the docs', 'each file with what the docs say about it, or the test that covers it', explained, 'g-docs'),
      ...group('Not in any doc', 'changes no doc of this work item talks about: worth a look', loose, 'g-loose'),
      h('p.muted.small', { text: 'Click a line number to open it in the editor, 💬 to comment on the line.' }),
    );
    this.scroll.scrollTop = top;
  }

  private renderMentions(list: Mention[]): HTMLElement | null {
    if (list.length === 0) return null;
    return h(
      'ul.dmentions',
      {},
      list.map((m) =>
        h(
          'li',
          {},
          m.via ? h('span.dm-via', {}, 'covered by ', h('a.dm-file', { href: '#', 'data-open-file': m.via, 'data-open-line': '', text: m.via }), ' · ') : null,
          h('a.dm-where', { href: '#', 'data-jump-doc': m.doc, 'data-jump-line': String(m.line), title: `Open ${m.doc} there`, text: `${m.doc.split('/').pop()!.replace(/\.md$/i, '')}${m.section ? ` › ${m.section}` : ''}` }),
          m.ids.length ? h('span.dm-ids', {}, m.ids.map((id) => h('span.tag', { text: id }))) : null,
          m.via ? null : h('div.dm-text', { text: m.text }),
          m.reqs?.length ? h('ul.dm-reqs', {}, m.reqs.map((r) => h('li', {}, h('strong', { text: r.id }), r.text ? ` ${r.text}` : ''))) : null,
        ),
      ),
    );
  }

  // ---------- proposed commit and viewed files ----------

  private viewedKey(item: string, scope: DiffScope): string {
    return `cockpit.viewed.${item}.${scope}`;
  }
  private viewedOf(item: string, scope: DiffScope): Viewed {
    try {
      return JSON.parse(localStorage.getItem(this.viewedKey(item, scope)) ?? '{}') as Viewed;
    } catch {
      return {};
    }
  }
  private saveViewed(item: string, scope: DiffScope, v: Viewed): void {
    localStorage.setItem(this.viewedKey(item, scope), JSON.stringify(v));
  }
  private setViewed(f: DiffFile, scope: DiffScope, on: boolean): void {
    if (!this.item) return;
    const v = this.viewedOf(this.item, scope);
    if (on) v[f.path] = fileFingerprint(f);
    else delete v[f.path];
    this.saveViewed(this.item, scope, v);
    void this.renderDiff(true);
  }

  /**
   * The proposed commit: a drafted message for all that isn't committed yet. Reviewing (and
   * ticking files) is up to me; the commit never waits for ticks. One box per work item, kept
   * across live refreshes so what I type isn't lost.
   */
  private commitBox(item: string, files: number): HTMLElement {
    let c = this.commits.get(item);
    if (!c) {
      const msg = h('textarea.commit-msg', { rows: 3, placeholder: 'Commit message', spellcheck: false }) as HTMLTextAreaElement;
      const info = h('span.muted.small');
      const head = h('strong');
      const commitBtn = h('button.primary', { text: 'Commit' });
      const redraftBtn = h('button', { text: 'Draft again', title: 'Ask Claude for a new message from the current changes' });
      const el = h('section.commit-box', {}, h('div.row', {}, head, h('span.spacer'), info), msg, h('div.row', {}, h('span.muted.small', { text: 'Review the diff below, then commit. Ticking files is optional.' }), h('span.spacer'), redraftBtn, commitBtn));
      const box = { el, msg, head, info, edited: false };
      c = box;
      msg.addEventListener('input', () => (box.edited = true));
      const draft = async (redraft: boolean) => {
        info.textContent = 'Claude is drafting the message…';
        redraftBtn.setAttribute('disabled', '');
        const r = await api.commitDraft(item, redraft);
        redraftBtn.removeAttribute('disabled');
        if (r.message && (redraft || !box.edited)) {
          msg.value = r.message;
          box.edited = false;
        }
        info.textContent = r.error ?? (r.stale ? 'The changes moved on since this draft.' : 'Drafted by Claude · edit as you like');
      };
      redraftBtn.addEventListener('click', () => void draft(true));
      commitBtn.addEventListener('click', async () => {
        commitBtn.setAttribute('disabled', '');
        const r = await api.commit(item, msg.value);
        commitBtn.removeAttribute('disabled');
        if (!r.ok) {
          info.textContent = r.error ?? 'The commit failed.';
          return;
        }
        this.commits.delete(item);
        localStorage.removeItem(this.viewedKey(item, 'next'));
        toast(`Committed ${r.hash}: ${msg.value.split('\n')[0]}`);
        void this.renderDiff(true);
      });
      this.commits.set(item, box);
      void draft(false);
    }
    c.head.textContent = `Proposed commit · ${files} file${files === 1 ? '' : 's'}`;
    return c.el;
  }

  private renderDiffFile(f: DiffFile, open: boolean, mentions: Mention[], viewed = false, scope: DiffScope = 'branch'): HTMLElement {
    const adds = f.lines.filter((l) => l.kind === 'add').length;
    const dels = f.lines.filter((l) => l.kind === 'del').length;
    const firstNew = f.lines.find((l) => l.kind === 'add')?.newNo ?? f.lines.find((l) => l.newNo !== null)?.newNo ?? null;
    const docs = [...new Set(mentions.map((m) => m.doc.split('/').pop()!.replace(/\.md$/i, '')))];
    const reqs = [...new Set(mentions.flatMap((m) => (m.reqs ?? []).map((r) => r.id)))];
    const ids = [...new Set(mentions.flatMap((m) => m.ids))];
    const via = [...new Set(mentions.map((m) => m.via).filter(Boolean))] as string[];
    const sections = [...new Set(mentions.filter((m) => !m.via && m.section && !/test\s*→\s*code/i.test(m.section)).map((m) => m.section!))];
    const why = [
      reqs.length ? reqs.join(' ') : ids.join(' '),
      sections.length ? sections.slice(0, 2).join(', ') : '',
      via.length ? `via ${via.map((v) => v.split('/').pop()).join(', ')}` : '',
    ].filter(Boolean);
    const viewedBox = h('input', { type: 'checkbox', checked: viewed }) as HTMLInputElement;
    // A click on the tick only ticks: it doesn't fold or unfold the file.
    viewedBox.addEventListener('click', (e) => e.stopPropagation());
    viewedBox.addEventListener('change', () => this.setViewed(f, scope, viewedBox.checked));
    const head = h(
      'summary',
      {},
      h(
        'div.drow',
        {},
        h('label.dviewed', { title: 'Viewed: folds the file away until its diff changes' }, viewedBox, ' viewed'),
        h('span.dpath', { text: f.oldPath ? `${f.oldPath} → ${f.path}` : f.path }),
        docs.length ? h('span.ddocs', {}, docs.map((x) => h('span.tag.doc', { text: x }))) : null,
        h('span.dstat', {}, h('span.add', { text: `+${adds}` }), ' ', h('span.del', { text: `−${dels}` })),
        f.status !== 'modified' ? h('span.tag', { text: f.status }) : null,
        f.status !== 'deleted' ? h('button.mini.dopen', { text: 'open ↗', title: `Open in the editor${firstNew ? ` at line ${firstNew}` : ''}`, 'data-open-file': f.path, 'data-open-line': firstNew ?? '' }) : null,
      ),
      why.length ? h('div.dwhy', { text: why.join(' · ') }) : null,
    );
    const num = (l: DiffLine | null, side: 'old' | 'new') => {
      const no = l ? (side === 'old' ? l.oldNo : l.newNo) : null;
      if (no === null || !l || l.kind === 'hunk') return h('td.ln');
      // A deleted line opens where it was; the editor shows the new file.
      return h('td.ln', { 'data-file': f.path, 'data-line': no, title: side === 'new' ? `Open ${f.path}:${no}` : `Open ${f.path} near line ${no}`, text: String(no) });
    };
    const code = (l: DiffLine | null) => {
      const td = h('td.code', { class: l ? `k-${l.kind}` : 'k-empty' }, l ? (l.kind === 'hunk' ? l.text : l.text || ' ') : '');
      if (l && l.kind !== 'hunk') {
        const no = l.newNo ?? l.oldNo;
        td.append(h('button.cmt', { title: 'Comment on this line', text: '💬', 'data-file': f.path, 'data-line': no ?? '', 'data-text': l.text }));
      }
      return td;
    };
    let rows: HTMLElement[];
    if (f.binary) rows = [h('tr', {}, h('td.code.k-hunk', { colspan: 4, text: 'binary or large file' }))];
    else if (this.diffLayout === 'side') rows = sideBySide(f.lines).map(([a, b]) => h('tr', {}, num(a, 'old'), code(a), num(b, 'new'), code(b)));
    else rows = f.lines.map((l) => h('tr', {}, num(l, 'old'), num(l, 'new'), code(l)));
    const det = h('details.dfile', { 'data-path': f.path, class: viewed ? 'viewed' : '' }, head, this.renderMentions(mentions), h('table.diff', { class: this.diffLayout }, h('tbody', {}, rows)));
    det.open = open;
    return det;
  }

  // ---------- test helpers ----------

  commentsOf(item: string): Comment[] {
    return this.comments.get(item) ?? [];
  }
  addCommentForTest(c: Omit<Comment, 'id'>): void {
    this.addComment({ ...(c as Comment), id: newId() });
  }
}
