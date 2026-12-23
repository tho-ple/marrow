import mermaid from 'mermaid';
import { buildPrompt, deleteComment, editComment, sendTarget, type Comment } from '../core/comments';
import { findCodeRefs, type Mention } from '../core/coderefs';
import { diffScope, sideBySide, type DiffFile, type DiffLine } from '../core/diff';
import { autoOpen, isSpecDoc, isSpecPhase } from '../core/docsPane';
import { resolveLink } from '../core/links';
import type { SecretsView } from '../core/secrets';
import type { WhyAnswer } from '../core/why';
import type { DiffScope, DiffView, OverviewView, OpenedDoc, PaneDoc, RefQuery } from '../shared/api';
import { actions } from './actions';
import { KeptComments, saveDraft, textDraft } from './drafts';
import { icon } from './icons';
import { ownWorktree, phaseDone } from './itemActions';
import { api, h, relTime } from './dom';
import { cardOf, state } from './state';
import { sessionsOf } from './entries';
import { historyDialog } from './history';
import { sanitize } from './sanitize';
import { openCodeFile } from './openWith';
import { confirmBox, toast } from './ui';
import { workflowReport, workflowStarter } from './workflows';

// COLOR-4: diagrams take the brand palette from the kit's tokens (mermaid needs the values, not var()).
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--marrow-${name}`).trim();
mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  theme: 'base',
  themeVariables: {
    darkMode: true,
    background: token('bg-panel'),
    fontFamily: token('font-sans'),
    primaryColor: token('bg-elevated'),
    primaryTextColor: token('text-primary'),
    primaryBorderColor: token('terracotta'),
    secondaryColor: token('burgundy'),
    secondaryTextColor: token('text-primary'),
    secondaryBorderColor: token('border'),
    tertiaryColor: token('bg-panel'),
    tertiaryTextColor: token('text-primary'),
    tertiaryBorderColor: token('border'),
    lineColor: token('text-muted'),
    textColor: token('text-primary'),
    mainBkg: token('bg-elevated'),
    nodeBorder: token('terracotta'),
    clusterBkg: token('bg-canvas'),
    clusterBorder: token('border'),
    edgeLabelBackground: token('bg-panel'),
    noteBkgColor: token('bg-elevated'),
    noteTextColor: token('text-secondary'),
    noteBorderColor: token('burgundy'),
    actorBkg: token('bg-elevated'),
    actorBorder: token('terracotta'),
    actorTextColor: token('text-primary'),
    signalColor: token('text-secondary'),
    signalTextColor: token('text-primary'),
  },
});

/** lastDoc value for "the overview was open". */
const OVERVIEW = '#overview';
const isTask = (rel: string) => /\/task\.md$/i.test(rel);

let seq = 0;
const newId = () => `c${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Artifact tab keys besides docs (which use their repo-relative path). */
export const CHANGES = '#changes';
const label = (key: string) => (key === OVERVIEW ? 'Overview' : key === CHANGES ? 'Changes' : key.split('/').pop()!.replace(/\.md$/i, ''));

/**
 * IDE-2: the editor area. The active spec's artifacts open as tabs (Overview, its docs,
 * Changes); the headline and strip sit above them in the glance bar.
 */
export interface PanePlace {
  item: string;
  key: string;
  open: string[];
  layout: 'inline' | 'side';
  scroll: number;
  commit: string | null;
}

/** Scrolls to where it was; what loads late (diagrams, long chats) may only make room for it a moment later. */
export function scrollBack(el: HTMLElement, top: number, until = Date.now() + 1500): void {
  el.scrollTop = top;
  if (Math.abs(el.scrollTop - top) > 1 && Date.now() < until) requestAnimationFrame(() => scrollBack(el, top, until));
}

export class Pane {
  readonly el: HTMLElement;
  private scroll = h('div.pane-scroll');
  private content = h('article.pane-content');
  private tray = h('div.pane-tray');
  private selBtn = h('button.sel-btn.hidden', { text: '💬 Comment' });
  private whyBtn = h('button.why-btn.hidden', { text: 'why?', title: 'Which requirement and acceptance criterion this belongs to' });
  private pop = h('div.pane-pop.hidden');
  /** My default app for code files, for the ↗ tooltip; null: Marrow asks. */
  private editorLabel: string | null = null;

  item: string | null = null;
  rel: string | null = null;
  mode: 'doc' | 'diff' | 'overview' = 'overview';
  diffLayout: 'inline' | 'side' = 'inline';
  lastInteraction: number | null = null;
  /** Spec phase: the spec opens first (see isSpecPhase). */
  specMode = false;
  private docs: PaneDoc[] = [];
  private lastDoc = new Map<string, string>();
  /** Open artifact tabs per item, in order. */
  private open = new Map<string, string[]>();
  private comments = new KeptComments();
  private load = 0;
  private showing: { item: string | null; done: Promise<void> } | null = null;
  private glanceLoad = 0;
  private whyTarget: HTMLElement | null = null;
  /** The diff scope I picked; null: Cockpit picks (the next commit when there is one). */
  private diffWant: DiffScope | null = null;
  private startDiff: string | null = null;
  /** The shown item's step and session states, last time the glance drew them. */
  private liveSig = '';
  /** The proposed-commit box per work item, kept so a typed message survives live refreshes. */
  private commits = new Map<string, { el: HTMLElement; msg: HTMLTextAreaElement; head: HTMLElement; info: HTMLElement; edited: boolean; none: boolean; refresh: () => void; show: (s: SecretsView | null) => void }>();

  constructor(
    private glance: HTMLElement,
    private tabs: HTMLElement,
    /** Told whenever the open artifact or the item's docs change (the explorer marks them). */
    private changed: () => void = () => {},
  ) {
    this.scroll.append(this.content);
    this.el = h(
      'div.pane',
      // CHROME-2: clicking anywhere in the pane gives it focus, so its top edge lights up.
      { tabindex: '-1' },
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
    this.content.addEventListener('click', (e) => this.onClick(e));
    // Right-click on anything that opens a code file: "Open with…", as in Windows.
    this.content.addEventListener('contextmenu', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('a.coderef, [data-open-file]');
      if (!t) return;
      e.preventDefault();
      if (t.matches('a.coderef')) this.openCode(t.dataset.rel ?? '', Number(t.dataset.line) || null, true);
      else this.openCode(t.dataset.openFile ?? '', Number(t.dataset.openLine) || null, true);
    });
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

  /** The artifact shown now: OVERVIEW, CHANGES or a doc's path. */
  current(): string | null {
    if (!this.item) return null;
    return this.mode === 'overview' ? OVERVIEW : this.mode === 'diff' ? CHANGES : this.rel;
  }

  /** LIVE-3: what a new page needs to show the same: tabs, artifact, scroll, a message I typed. */
  place(): PanePlace | null {
    const key = this.current();
    if (!this.item || !key) return null;
    const c = this.commits.get(this.item);
    return { item: this.item, key, open: this.open.get(this.item) ?? [], layout: this.diffLayout, scroll: this.scroll.scrollTop, commit: c?.edited ? c.msg.value : null };
  }

  async putBack(p: PanePlace): Promise<void> {
    if (this.item !== p.item) return;
    this.open.set(p.item, p.open);
    this.diffLayout = p.layout;
    await this.openArtifact(p.key);
    const c = this.commits.get(p.item);
    if (c && p.commit !== null) {
      c.msg.value = p.commit;
      c.edited = true;
    }
    scrollBack(this.scroll, p.scroll);
  }

  /** The item's docs as last listed (for the explorer and Ctrl+K). */
  docList(): PaneDoc[] {
    return this.docs;
  }

  /** Opens an artifact of the shown item by its key. */
  async openArtifact(key: string): Promise<void> {
    if (key === OVERVIEW) return this.openOverview();
    if (key === CHANGES) return this.openDiff();
    return this.openDoc(key);
  }

  private keep(key: string): void {
    if (!this.item) return;
    const list = this.open.get(this.item) ?? [OVERVIEW];
    if (!list.includes(key)) list.push(key);
    this.open.set(this.item, list);
  }

  private async closeArtifact(key: string): Promise<void> {
    if (!this.item || key === OVERVIEW) return;
    const list = (this.open.get(this.item) ?? [OVERVIEW]).filter((k) => k !== key);
    this.open.set(this.item, list);
    if (this.current() === key) await this.openArtifact(list[list.length - 1] ?? OVERVIEW);
    else this.renderList();
  }

  // ---------- which work item ----------

  /** Asked again for the item it is just opening, it waits for that: a jump that follows must not be undone by it. */
  show(item: string | null): Promise<void> {
    if (this.showing?.item === item) return this.showing.done;
    const done = this.showNow(item).finally(() => {
      if (this.showing?.done === done) this.showing = null;
    });
    this.showing = { item, done };
    return done;
  }

  private async showNow(item: string | null): Promise<void> {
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
    this.liveSig = '';
    if (!item) {
      this.glance.replaceChildren();
      this.tabs.replaceChildren();
      return;
    }
    const card = cardOf(item);
    this.specMode = isSpecPhase(card?.phase);
    await this.refreshList();
    await this.openStart();
    if (this.mode !== 'overview') await this.refreshGlance();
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
    if (this.specMode) return this.specRel() ? this.openDoc(this.specRel()) : this.openOverview();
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
    const card = cardOf(this.item);
    const spec = isSpecPhase(card?.phase);
    await this.refreshList();
    // The headline says whose turn it is: a session that starts, stops or asks redraws it.
    const live = `${card?.phase}|${(card?.sessions ?? []).map((x) => `${x.id}:${x.status}`).join(',')}`;
    const moved = live !== this.liveSig;
    this.liveSig = live;
    if (spec === this.specMode) {
      if (moved && this.mode === 'overview') await this.openOverview(true);
      else if (moved) await this.refreshGlance();
      return;
    }
    await this.leaveDoc();
    if (this.mode === 'diff') api.watchDiff(null);
    this.specMode = spec;
    this.mode = 'overview';
    if (spec && this.specRel()) await this.openDoc(this.specRel());
    else await this.openOverview();
  }

  private async refreshList(): Promise<void> {
    if (!this.item) return;
    this.docs = await api.paneDocs(this.item);
    this.renderList();
  }

  /** The artifact tabs of the shown item: Overview first, then what I opened, in order. */
  private renderList(): void {
    if (!this.item) return;
    const cur = this.current();
    const list = this.open.get(this.item) ?? [OVERVIEW];
    if (cur && !list.includes(cur)) list.push(cur);
    this.open.set(this.item, list);
    this.tabs.replaceChildren(
      ...list.map((key) => {
        const changed = this.docs.find((d) => d.rel === key)?.changed ?? false;
        return h(
          'div.doctab',
          {
            class: `${key === cur ? 'active' : ''} ${key === OVERVIEW ? 'k-overview' : key === CHANGES ? 'k-changes' : 'k-doc'}`,
            'data-key': key,
            title: key.startsWith('#') ? label(key) : key,
            tabindex: 0,
            onclick: () => void this.openArtifact(key),
            onauxclick: (e: MouseEvent) => e.button === 1 && void this.closeArtifact(key),
            onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && void this.openArtifact(key),
          },
          icon(key === OVERVIEW ? 'overview' : key === CHANGES ? 'changes' : /spec\.md$/i.test(key) || key.startsWith('specs/') ? 'spec' : 'file', 13),
          h('span.doctab-label', { text: label(key) }),
          changed ? h('span.chg', { text: '●', title: 'changed since you last read it' }) : null,
          key === OVERVIEW
            ? null
            : h('button.doctab-x', {
                title: 'Close',
                'aria-label': 'Close',
                onclick: (e: MouseEvent) => {
                  e.stopPropagation();
                  void this.closeArtifact(key);
                },
              }, icon('x', 12)),
        );
      }),
    );
    this.changed();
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
    this.keep(rel);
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
            title: `${editor ? `Open in ${editor}` : 'Open… (choose the app)'}: ${hit.rel}${hit.line ? `:${hit.line}` : ''} · right-click: open with…`,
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

  /** ↗ and code links: my default app; none yet, or `ask`: "Open with…". */
  private openCode(rel: string, line: number | null, ask = false): void {
    if (this.item && rel) void openCodeFile(this.item, rel, line, ask);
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
    this.renderGlance(o);
    this.renderOverview(o);
    this.scroll.scrollTop = top;
    await this.linkCode(this.content.querySelector<HTMLElement>('.ov'), n);
  }

  /** Redraws the glance bar (headline, the one thing to do, the strip) without touching the editor. */
  async refreshGlance(): Promise<void> {
    if (!this.item) return;
    const n = ++this.glanceLoad;
    const item = this.item;
    const o = await api.overview(item);
    if (n !== this.glanceLoad || item !== this.item || !o) return;
    this.renderGlance(o);
  }

  private renderGlance(o: OverviewView): void {
    const f = o.front;
    const card = this.item ? cardOf(this.item) : undefined;
    const live = card?.sessions ?? [];

    const startSession = async () => card && actions.opened(await api.startStep(card.id));
    const goToSession = () => {
      const own = sessionsOf(this.item);
      const s = own.find((x) => x.status === 'needs-input') ?? own.find((x) => x.tab) ?? own[0];
      if (s) actions.showSession(s);
      else toast('No session for this spec.');
    };

    // ---- 1. the headline: whose turn it is, with the one thing to do about it ----
    const hl = o.headline;
    const act: Record<NonNullable<typeof hl.action>, [string, () => unknown]> = {
      'start-spec': ['start /spec', startSession],
      'add-ticket': ['add ticket', () => card && api.addTicket(card.id)],
      'approve-spec': ['✓ approve spec', () => card && phaseDone(card)],
      'go-to-session': ['go to session', goToSession],
      'start-session': ['start session', startSession],
      'review-checks': ['review checks', async () => (await this.openOverview(true), this.openSection('workflow'))],
      archive: ['archive', async () => card && (await api.archive(card.id)) && toast(`${f.key} archived.`)],
    };
    const buttons: HTMLElement[] = [];
    if (card && hl.action) buttons.push(h('button.mini.primary.ov-act', { text: act[hl.action][0], 'data-action': hl.action, onclick: () => void act[hl.action!][1]() }));
    // The next step is always one click, like on the old card: /spec again, or a work session.
    const n = card?.next;
    if (card && n && (n.kind === 'skill' || n.kind === 'prompt') && hl.action !== 'start-spec' && hl.action !== 'start-session')
      buttons.push(h('button.mini', { text: n.kind === 'skill' ? 'start /spec' : 'start session', 'data-action': 'start', title: `New Claude session in ${card.folder}: ${n.command}`, onclick: startSession }));
    if (card && f.phase === 'spec' && hl.action !== 'approve-spec') buttons.push(h('button.mini', { text: '✓ approve spec', 'data-action': 'approve', title: 'The spec is agreed: the agent may build it. Nothing starts on its own.', onclick: () => void phaseDone(card) }));
    if (card && f.phase === 'work') buttons.push(h('button.mini', { text: '✓ done', 'data-action': 'done', title: 'The spec is finished', onclick: () => void phaseDone(card) }));
    if (card && card.hasHandoff && f.phase !== 'done') buttons.push(h('button.mini', { text: 'continue', 'data-action': 'continue', title: `Fresh session with /continue ${f.key}`, onclick: async () => actions.opened(await api.continueItem(card.id)) }));
    const latest = o.latest;
    const now = h(
      'section.ov-now',
      { 'data-tone': hl.tone },
      h(
        'div.ov-now-head',
        {},
        h('span.ov-dot'),
        h('strong.ov-headline', { text: hl.text }),
        live.length ? h('span.muted.small', { text: `${live.length} session${live.length === 1 ? '' : 's'}` }) : null,
        h('span.spacer'),
        h('span.next-actions', {}, buttons),
      ),
      latest
        ? h(
            'div.ov-latest',
            { title: [latest.date, latest.topic, latest.text].filter(Boolean).join(' · ') },
            h('span.ov-date', { text: latest.date.replace(/^\d{4}-/, '') }),
            latest.topic ? h('span.tag', { text: latest.topic }) : null,
            h('span.ov-text', { text: latest.text }),
          )
        : null,
    );

    // ---- 2. the strip: spec, the agent's docs, my checks and my steps ----
    const mark = { done: '✓', now: '●', todo: '○', wait: '◐', fail: '✗' } as const;
    const strip = h(
      'ol.ov-strip',
      {},
      o.strip.map((st, i) => {
        const inner = [
          st.state === 'done' ? h('span.ov-mark', {}, icon('check', 12)) : h('span.ov-mark', { text: mark[st.state] }),
          st.run ? icon('play', 10) : null,
          h('span.ov-chip-label', { text: st.label }),
          st.note ? h('span.ov-chip-note', { text: st.note }) : null,
          st.changed ? h('span.chg', { text: '●', title: 'changed since you last read it' }) : null,
        ];
        const cls = `chip st-${st.state} k-${st.kind}${st.changed ? ' changed' : ''}`;
        let el: HTMLElement;
        if (st.run && card) el = h('button', { class: cls, title: `Start ${st.run} in a new Claude tab`, onclick: async () => actions.opened(await api.runStep(card.id, st.id)) }, inner);
        else if (st.kind === 'wf') el = h('button', { class: cls, title: 'Show the verification', onclick: () => this.openSection('workflow') }, inner);
        else if (st.kind === 'checks') el = h('button', { class: cls, title: 'Your checklist (verify.md)', onclick: () => this.openSection('checks') }, inner);
        else if (st.rel) el = h('button.doc-link', { class: cls, 'data-rel': st.rel, title: st.changed ? `${st.rel} · changed since you last read it` : `Open ${st.rel}`, onclick: () => void this.openDoc(st.rel!) }, inner);
        else el = h('span', { class: cls, title: st.kind === 'spec' ? 'No spec.md yet' : st.label }, inner);
        return h('li', {}, i ? h('span.ov-sep', { text: '›' }) : null, el);
      }),
    );
    const stepsNote = o.stepsError ? h('span.small.warn', { text: `Your steps didn’t load: ${o.stepsError}` }) : null;
    // Parallel specs in one folder: their uncommitted changes mix. One click gives this one its own worktree.
    const busy = card && card.sessions.length && card.sharesWith.length ? state.board.items.filter((x) => card.sharesWith.includes(x.key) && x.sessions.length > 0).map((x) => x.key) : [];
    const side = busy.length
      ? h(
          'div.side-by-side',
          { title: `${f.key} and ${busy.join(', ')} change files in the same folder: their uncommitted changes land in one commit.` },
          h('span', { text: `same folder as ${busy.join(', ')}` }),
          h('button.mini', { text: 'own worktree', onclick: () => card && void ownWorktree(card) }),
        )
      : null;
    this.glance.replaceChildren(now, h('div.glance-strip', {}, strip, stepsNote, side));
  }

  /** The Overview artifact: what it is, my checks, the hand-off, the workflow and the log. */
  private renderOverview(o: OverviewView): void {
    const f = o.front;
    const card = this.item ? cardOf(this.item) : undefined;
    const sanitized = (html: string) => {
      const d = h('div.markdown.small-md');
      d.innerHTML = sanitize(html);
      return d;
    };
    const fromLink = (rel: string, text = rel.split('/').pop()!) => h('a', { href: '#', 'data-jump-doc': rel, 'data-jump-line': '0', text });

    // ---- drill down: folded, each remembers whether I keep it open ----
    const b = o.brief;
    const whatBody = b.summaryHtml ? sanitized(b.summaryHtml) : null;
    if (whatBody) whatBody.classList.add('ov-what-body');
    const item = this.item;
    const lost = o.lost.length
      ? h(
          'p.ov-lost',
          {},
          h('span', { text: o.lost.length === 1 ? 'An artifact is gone: ' : `${o.lost.length} artifacts are gone: ` }),
          ...o.lost.map((rel) => h('button.link', { text: rel.split('/').pop()!, title: 'See its last version and bring it back', onclick: () => item && void historyDialog(item, rel) })),
        )
      : null;
    const what = h(
      'div.ov-what',
      { 'data-source': b.source },
      h(
        'div.ov-what-head',
        {},
        b.rel ? h('span.ov-sub', {}, 'from ', fromLink(b.rel), b.source === 'spec' ? ` · ${b.requirements ?? 0} requirements` : '') : null,
        b.source === 'ticket' ? h('span.tag.nospec', { text: 'no spec written', title: 'The ticket stands in.' }) : null,
      ),
      whatBody,
      b.criteriaHtml ? h('div.ov-criteria', {}, h('div.ov-sub2', { text: 'Acceptance criteria' }), sanitized(b.criteriaHtml)) : null,
      b.source === 'none' ? h('p.muted.small', { text: 'No spec.md and no ticket.md yet.' }) : null,
    );

    const addInput = h('input.ov-check-add', { type: 'text', placeholder: 'Add something to check before it’s done… (Enter)' }) as HTMLInputElement;
    addInput.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter' || !addInput.value.trim() || !this.item) return;
      await api.addCheck(this.item, addInput.value);
      addInput.value = '';
      await this.openOverview(true);
      this.content.querySelector<HTMLInputElement>('.ov-check-add')?.focus();
    });
    const checks = h(
      'div.ov-checks',
      {},
      o.checks.length
        ? h(
            'ul.ov-checklist',
            {},
            o.checks.map((c) => {
              const box = h('input', { type: 'checkbox', checked: c.done }) as HTMLInputElement;
              box.addEventListener('change', async () => {
                if (!this.item) return;
                await api.toggleCheck(this.item, c.line, box.checked);
                await this.openOverview(true);
              });
              return h('li', { class: c.done ? 'done' : '' }, h('label', {}, box, h('span', { text: c.text })));
            }),
          )
        : h('p.muted.small', { text: 'Nothing yet. What you add goes into verify.md. The agent reads it and may tick off what it checked.' }),
      addInput,
      h(
        'p.muted.small',
        {},
        'Steps like PR or review come from ',
        h('a', { href: '#', text: 'your steps', title: o.stepsFile, onclick: (e: MouseEvent) => (e.preventDefault(), this.item && void api.editSteps(this.item)) }),
        '.',
      ),
    );


    const handoff =
      o.handoff && (o.handoff.next || o.handoff.open)
        ? h(
            'div.ov-handoff',
            {},
            h('div.ov-sub', {}, 'From ', fromLink(o.handoff.rel)),
            o.handoff.next ? h('div', {}, h('div.ov-sub2', { text: 'Next' }), sanitized(o.handoff.next)) : null,
            o.handoff.open ? h('div', {}, h('div.ov-sub2', { text: 'Open questions' }), sanitized(o.handoff.open)) : null,
          )
        : null;

    const taskRel = o.docs.find(isTask);
    const timeline = h(
      'div',
      {},
      o.log.length
        ? h(
            'ol.ov-log.ov-timeline',
            {},
            o.log
              .slice()
              .reverse()
              .map((e) => h('li', {}, h('span.ov-date', { text: e.date }), e.topic ? h('span.tag', { text: e.topic }) : null, h('span.ov-text', { text: e.text || '·' }))),
          )
        : h('p.muted.small', { text: 'Nothing logged yet.' }),
      taskRel ? h('p.muted.small', {}, fromLink(taskRel, 'task.md as written')) : null,
    );

    const nDone = o.checks.filter((c) => c.done).length;
    // With a workflow, the verification is what I came for: open unless I folded it.
    if (o.workflow && localStorage.getItem('cockpit.ov.open.workflow') === null) localStorage.setItem('cockpit.ov.open.workflow', '1');
    const wfSection = o.workflow
      ? this.section(
          'workflow',
          'Verification',
          o.workflow.total ? `${o.workflow.passed}/${o.workflow.total}` : null,
          workflowReport({ item: this.item!, repo: o.repo, w: o.workflow, openDoc: (rel) => void this.openDoc(rel), showFile: (rel) => this.item && void api.showFile(this.item, rel) }),
        )
      : card && f.phase !== 'done'
        ? this.section('workflow', 'Workflow', null, workflowStarter({ item: card.id, repo: o.repo, opened: (t) => actions.opened(t as never) }))
        : null;
    this.content.replaceChildren(
      h(
        'div.ov',
        {},
        h('h1.ov-title', {}, h('span.key', { text: f.key }), ' ', f.title),
        h('div.ov-meta', {}, h('span.ov-step', { text: f.phase }), f.branch ? h('span', { text: `${f.branch} → ${f.base}` }) : null, h('span.muted', { text: o.repo }), f.speckit ? h('span.tag', { text: `spec-kit · ${f.speckit}` }) : null),
        h(
          'div.ov-secs',
          {},
          o.workflow ? wfSection : null,
          lost,
          this.section('what', 'What it is', null, what),
          this.section('checks', 'Checks', o.checks.length ? `${nDone}/${o.checks.length}` : null, checks),
          handoff ? this.section('handoff', 'Hand-off', null, handoff) : null,
          o.workflow ? null : wfSection,
          this.section('log', 'Log', o.log.length ? String(o.log.length) : null, timeline),
        ),
      ),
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
  }

  /** A folded part of the overview; whether I keep it open is remembered across items. */
  private section(id: string, title: string, count: string | null, body: HTMLElement): HTMLElement {
    const key = `cockpit.ov.open.${id}`;
    const det = h('details.ov-sec', { 'data-sec': id }, h('summary', {}, h('span.ov-sec-title', { text: title }), count ? h('span.ov-sec-count', { text: count }) : null), body) as HTMLDetailsElement;
    const kept = localStorage.getItem(key);
    det.open = kept === null ? id !== 'log' : kept === '1';
    det.addEventListener('toggle', () => localStorage.setItem(key, det.open ? '1' : '0'));
    return det;
  }

  private openSection(id: string): void {
    const det = this.content.querySelector<HTMLDetailsElement>(`details.ov-sec[data-sec="${id}"]`);
    if (!det) return;
    det.open = true;
    det.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  private renderDoc(doc: OpenedDoc): void {
    const body = h('div.markdown');
    body.innerHTML = sanitize(doc.html);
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
    const item = this.item;
    const past = h('button.link.small.doc-history', { text: 'History', title: 'Earlier versions Marrow kept: compare and restore', onclick: () => item && void historyDialog(item, doc.rel) });
    const path = h('p.path', {}, h('span', { text: doc.rel }), this.sizeTag(doc), past);
    this.content.replaceChildren(...([path, note, meta, body].filter(Boolean) as HTMLElement[]));
  }

  /** Lines and approx. tokens, for a sense of size. */
  private sizeTag(doc: OpenedDoc): HTMLElement {
    const { lines, tokens } = doc.size;
    const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
    return h('span.doc-size', { title: `About ${tokens} tokens (characters / 4)`, text: `${lines} lines · ~${fmt(tokens)} tokens` });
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
        void this.openDoc(t.rel);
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
      e.stopPropagation();
      return this.openCode(open.dataset.openFile ?? '', Number(open.dataset.openLine) || null, open.hasAttribute('data-open-with'));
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
    if (this.mode !== 'overview') void this.refreshGlance();
    if (this.mode === 'diff') return;
    if (this.specMode && isSpecDoc(rel)) {
      // The spec comes into view as it is written, unless I'm reading something.
      if (rel === this.rel || decision === 'show') await this.openDoc(rel, rel === this.rel);
      else if (this.mode === 'overview') await this.openOverview(true);
      return;
    }
    // task.md feeds the overview; it never pushes itself into view as a doc.
    if (isTask(rel) || /\/handoff\.md$/i.test(rel)) {
      if (this.mode === 'overview') await this.openOverview(true);
      else if (rel === this.rel) await this.openDoc(rel, true);
      return;
    }
    if (decision === 'show' && rel !== this.rel && !this.specMode) await this.openDoc(rel);
    else if (rel === this.rel) await this.openDoc(rel, true);
    else if (this.mode === 'overview') await this.openOverview(true);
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
    // A click elsewhere closes the box: the same place brings the text back.
    const kept = `comment.${this.item}.${where}.${quote.slice(0, 200)}`;
    ta.value = textDraft(kept);
    ta.addEventListener('input', () => saveDraft(kept, ta.value));
    const done = () => {
      saveDraft(kept, null);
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
      h('div.actions', {}, h('button', { text: 'Cancel', onclick: () => (saveDraft(kept, null), this.pop.classList.add('hidden')) }), h('button.primary', { text: 'Add comment', onclick: done })),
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
      const s = sessionsOf(this.item).find((x) => x.tab === target.tab);
      if (s) actions.showSession(s);
      toast(`Sent ${list.length} comment${list.length === 1 ? '' : 's'} to the session.`);
      this.comments.set(this.item, []);
      this.renderTray();
      return;
    }
    // START-1: no live session: the comments stay in the tray; only the button starts one.
    const item = this.item;
    const n = list.length;
    toast(`No live session for ${card?.key ?? 'this item'}. ${n === 1 ? 'Your comment stays' : `Your ${n} comments stay`} in the tray.`, [
      {
        label: 'start session with comments',
        primary: true,
        run: async () => {
          const now = this.comments.get(item) ?? [];
          if (now.length === 0) return;
          actions.opened(await api.startStep(item, buildPrompt(now)));
          this.comments.set(item, []);
          if (this.item === item) this.renderTray();
        },
      },
      { label: 'Not now', run: () => {} },
    ], 20000);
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
    this.keep(CHANGES);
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
    const [d, editorLabel] = await Promise.all([api.diff(item, this.diffWant ?? undefined, this.leftOut(item)), api.editorName()]);
    this.editorLabel = editorLabel;
    if (n !== this.load || this.mode !== 'diff') return;
    const top = keep ? this.scroll.scrollTop : 0;
    // Files start collapsed; on a live refresh keep open whichever ones the user expanded.
    const opened = keep ? new Set([...this.content.querySelectorAll<HTMLDetailsElement>('details.dfile[open]')].map((x) => x.dataset.path)) : new Set<string | undefined>();
    const explained = d.files.filter((f) => d.mentions[f.path]?.length);
    const loose = d.files.filter((f) => !d.mentions[f.path]?.length);
    const scope = diffScope(d.base, d.ahead, d.scope);
    // The two scopes only differ when something is uncommitted and the branch has commits of its own.
    const scopeBtn = (sc: DiffScope, text: string) =>
      h('button', { class: d.scope === sc ? 'active' : '', text, title: sc === 'next' ? 'Only what isn’t committed yet: what the commit takes' : `Everything on the branch vs ${d.base}`, 'data-scope': sc, onclick: () => ((this.diffWant = sc), void this.renderDiff()) });
    const scopeEl =
      d.pending > 0 && d.ahead > 0
        ? h('span.seg-group', { title: scope.detail }, scopeBtn('next', 'Next commit'), scopeBtn('branch', 'Whole branch'))
        : null;
    const layout = h('button.diff-layout', {
      text: this.diffLayout === 'side' ? '⇆ split' : '≡ inline',
      title: this.diffLayout === 'side' ? 'Side by side · click for inline' : 'Inline · click for side by side',
      onclick: () => ((this.diffLayout = this.diffLayout === 'side' ? 'inline' : 'side'), void this.renderDiff(true)),
    });
    const bar = h(
      'div.diff-bar',
      {},
      scopeEl ?? h('strong.diff-scope', { text: scope.title, title: scope.detail }),
      d.files.length ? h('span.diff-count', { text: `${d.files.length} file${d.files.length === 1 ? '' : 's'}` }) : null,
      h('span.spacer'),
      d.files.length ? layout : null,
    );
    const group = (title: string, hint: string, files: DiffFile[], cls: string) =>
      files.length
        ? [
            h('div.dgroup', { class: cls, title: hint }, h('strong', { text: `${title} · ${files.length}` })),
            ...files.map((f) => this.renderDiffFile(f, opened.has(f.path), d.mentions[f.path] ?? [], d.scope)),
          ]
        : [];
    this.content.replaceChildren(
      bar,
      ...(d.pending > 0 ? [this.commitBox(item, d.pending, d.chosen, d.secrets)] : []),
      ...this.discardedLines(item, d.discarded),
      ...(d.note ? [h('p.muted.small', { text: d.note })] : []),
      ...(d.files.length === 0 ? [h('p.empty', { text: d.ahead > 0 ? 'No changes.' : 'Nothing uncommitted: the working tree matches the last commit.' })] : []),
      // Only split by docs when both kinds are there; one kind needs no heading.
      ...(explained.length && loose.length
        ? [
            ...group('In the docs', 'Each file with what the docs say about it, or the test that covers it', explained, 'g-docs'),
            ...group('Not in any doc', 'No doc of this work item talks about these: worth a look', loose, 'g-loose'),
          ]
        : d.files.map((f) => this.renderDiffFile(f, opened.has(f.path), d.mentions[f.path] ?? [], d.scope))),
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

  // ---------- proposed commit ----------

  /**
   * The proposed commit: a drafted message for all that isn't committed yet. Reviewing (and
   * ticking files) is up to me; the commit never waits for ticks. One box per work item, kept
   * across live refreshes so what I type isn't lost.
   */
  /** GIT-1: files I left out of the next commit, per item (a renamed one with its old path). */
  private excluded = new Map<string, Set<string>>();
  private leftOut(item: string): string[] {
    return [...(this.excluded.get(item) ?? [])];
  }
  private take(f: DiffFile, on: boolean): void {
    if (!this.item) return;
    const set = this.excluded.get(this.item) ?? new Set<string>();
    for (const p of [f.path, f.oldPath]) if (p) on ? set.delete(p) : set.add(p);
    this.excluded.set(this.item, set);
    void this.renderDiff(true);
  }
  private async discardFile(f: DiffFile): Promise<void> {
    const item = this.item;
    if (!item) return;
    const fresh = f.status === 'untracked' || f.status === 'added';
    const ok = await confirmBox('Discard changes?', fresh ? `${f.path} is new: it will be deleted. You can bring it back for a week.` : `${f.path} goes back to the last commit. You can bring the changes back for a week.`, 'Discard');
    if (!ok) return;
    const r = await api.discard(item, [f.path]);
    if (!r.ok) return void toast(r.error ?? 'Could not discard it.');
    toast(`Discarded ${f.path}.`, [{ label: 'Bring back', run: () => this.bringBack(item, r.id!) }, { label: 'OK', run: () => {} }], 20000);
  }
  private async bringBack(item: string, id: string): Promise<void> {
    const r = await api.undiscard(item, id);
    toast(r.ok ? 'Brought back.' : (r.error ?? 'Could not bring it back.'));
  }
  private discardedLines(item: string, list: DiffView['discarded']): HTMLElement[] {
    if (!list.length) return [];
    const row = (d: DiffView['discarded'][number]) => h('li', {}, h('code', { text: d.paths.join(', ') }), h('span.muted', { text: relTime(d.at) }), h('button.link', { text: 'bring back', onclick: () => void this.bringBack(item, d.id) }));
    return [h('details.discarded', {}, h('summary', { text: `Discarded · ${list.length}` }), h('ul', {}, ...list.map(row)))];
  }

  private commitBox(item: string, files: number, chosen: number, secrets: SecretsView | null): HTMLElement {
    let c = this.commits.get(item);
    if (!c) {
      const msg = h('textarea.commit-msg', { rows: 3, placeholder: 'Commit message', spellcheck: false }) as HTMLTextAreaElement;
      const info = h('span.muted.small');
      const head = h('strong');
      const commitBtn = h('button.primary', { text: 'Commit' });
      const redraftBtn = h('button.link', { text: '↻ redraft', title: 'Ask Claude for a new message from the current changes' });
      const warn = h('div.commit-secrets.hidden');
      const el = h('section.commit-box', {}, h('div.row', {}, head, info, h('span.spacer'), redraftBtn, commitBtn), warn, msg);
      // SEC-1: possible secrets in the changes; what I allowed holds for exactly these.
      let found: SecretsView | null = null;
      let mayDraft: string | null = null;
      let mayCommit: string | null = null;
      let asked = false;
      const refresh = () => {
        commitBtn.toggleAttribute('disabled', box.none || (!!found && mayCommit !== found.token));
        redraftBtn.classList.toggle('hidden', !!found && mayDraft !== found.token);
      };
      const show = (s: SecretsView | null) => {
        if (!s && !asked) void draft(false);
        if (s?.token === found?.token) return;
        found = s;
        mayDraft = mayCommit = null;
        warn.classList.toggle('hidden', !s);
        warn.replaceChildren(...(s ? this.secretsList(s, (on) => ((mayCommit = on ? s.token : null), refresh()), () => ((mayDraft = s.token), void draft(false))) : []));
        if (s && !asked) info.textContent = 'not drafted: nothing was sent to Claude';
        refresh();
      };
      const box = { el, msg, head, info, edited: false, none: false, show, refresh };
      c = box;
      msg.addEventListener('input', () => (box.edited = true));
      const draft = async (redraft: boolean) => {
        asked = true;
        info.textContent = 'drafting…';
        redraftBtn.setAttribute('disabled', '');
        const r = await api.commitDraft(item, redraft, mayDraft ?? undefined, this.leftOut(item));
        redraftBtn.removeAttribute('disabled');
        if (r.secrets) {
          // Main refused: the findings on screen weren't these. Once they are gone it drafts by itself.
          asked = false;
          info.textContent = 'not drafted: nothing was sent to Claude';
          return show(r.secrets);
        }
        refresh();
        if (r.message && (redraft || !box.edited)) {
          msg.value = r.message;
          box.edited = false;
        }
        info.textContent = r.error ?? (r.stale ? 'changes moved on since this draft' : 'drafted by Claude');
      };
      redraftBtn.addEventListener('click', () => void draft(true));
      commitBtn.addEventListener('click', async () => {
        commitBtn.setAttribute('disabled', '');
        const r = await api.commit(item, msg.value, mayCommit ?? undefined, this.leftOut(item));
        commitBtn.removeAttribute('disabled');
        if (!r.ok) {
          if (r.secrets !== undefined) show(r.secrets);
          refresh();
          info.textContent = r.error ?? 'The commit failed.';
          return;
        }
        this.commits.delete(item);
        toast(`Committed ${r.hash}: ${msg.value.split('\n')[0]}`);
        void this.renderDiff(true);
      });
      this.commits.set(item, box);
    }
    c.none = chosen === 0;
    c.show(secrets);
    c.refresh();
    c.head.textContent = chosen === files ? `Commit ${files} file${files === 1 ? '' : 's'}` : `Commit ${chosen} of ${files} files`;
    return c.el;
  }

  /** SEC-1: where a secret may be, masked. Drafting and committing each need my word. */
  private secretsList(s: SecretsView, confirm: (on: boolean) => void, draftAnyway: () => void): HTMLElement[] {
    const n = s.findings.length;
    const row = (f: SecretsView['findings'][number]) =>
      h(
        'li',
        {},
        h('a.sec-where', { href: '#', 'data-open-file': f.file, 'data-open-line': f.line ?? '', title: 'Open in the editor', text: f.line === null ? f.file : `${f.file}:${f.line}` }),
        h('span.sec-kind', { text: f.kind }),
        f.masked ? h('code.sec-value', { text: f.masked }) : null,
      );
    const tick = h('input', { type: 'checkbox' }) as HTMLInputElement;
    tick.addEventListener('change', () => confirm(tick.checked));
    const draft = h('button.link.sec-draft', { text: 'Draft anyway', title: 'Sends the changes to Claude; the values found are masked and files that hold secrets go without their content' });
    draft.addEventListener('click', () => (draft.remove(), draftAnyway()));
    return [
      h('strong', { text: n === 1 ? 'Possible secret in these changes' : `${n} possible secrets in these changes` }),
      h('ul', {}, s.findings.slice(0, 5).map(row)),
      ...(n > 5 ? [h('details', {}, h('summary', { text: `${n - 5} more` }), h('ul', {}, s.findings.slice(5, 200).map(row)), n > 200 ? h('p.muted.small', { text: `and ${n - 200} others` }) : null)] : []),
      h('div.row', {}, h('label.sec-ok', {}, tick, ' I checked these, commit them'), h('span.spacer'), draft),
    ];
  }

  private renderDiffFile(f: DiffFile, open: boolean, mentions: Mention[], scope: DiffScope = 'branch'): HTMLElement {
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
    const takeBox = h('input', { type: 'checkbox', checked: !this.item || !this.excluded.get(this.item)?.has(f.path), 'aria-label': `Commit ${f.path}` }) as HTMLInputElement;
    takeBox.addEventListener('click', (e) => e.stopPropagation());
    takeBox.addEventListener('change', () => this.take(f, takeBox.checked));
    const slash = f.path.lastIndexOf('/');
    const head = h(
      'summary',
      {},
      h(
        'div.drow',
        {},
        scope === 'next' ? h('label.dtake', { title: 'In this commit' }, takeBox) : null,
        h('span.dchev', { text: '›' }),
        h('span.dpath', { title: f.oldPath ? `${f.oldPath} → ${f.path}` : f.path }, f.oldPath ? h('span.ddir', { text: `${f.oldPath} → ` }) : null, h('span.ddir', { text: f.path.slice(0, slash + 1) }), h('span.dname', { text: f.path.slice(slash + 1) })),
        f.status !== 'modified' ? h('span.tag', { text: f.status }) : null,
        h('span.dstat', {}, h('span.add', { text: `+${adds}` }), ' ', h('span.del', { text: `−${dels}` })),
        h('span.spacer'),
        scope === 'next' ? h('button.icon.ddiscard', { text: '↶', title: 'Discard these changes…', 'aria-label': `Discard changes in ${f.path}`, onclick: (e: MouseEvent) => (e.preventDefault(), e.stopPropagation(), void this.discardFile(f)) }) : null,
        f.status !== 'deleted'
          ? h(
              'span.dopen-split',
              {},
              h('button.icon.dopen', { text: '↗', title: `${this.editorLabel ? `Open in ${this.editorLabel}` : 'Open… (choose the app)'}${firstNew ? ` at line ${firstNew}` : ''}`, 'aria-label': `Open ${f.path}`, 'data-open-file': f.path, 'data-open-line': firstNew ?? '' }),
              h('button.icon.dopen-with', { text: '▾', title: 'Open with…', 'aria-label': `Open ${f.path} with…`, 'data-open-file': f.path, 'data-open-line': firstNew ?? '', 'data-open-with': '' }),
            )
          : null,
      ),
      why.length || docs.length ? h('div.dwhy', {}, docs.length ? h('span.ddocs', { text: docs.join(', ') }) : null, why.length ? h('span', { text: `${docs.length ? ' · ' : ''}${why.join(' · ')}` }) : null) : null,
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
    const det = h('details.dfile', { 'data-path': f.path }, head, this.renderMentions(mentions), h('table.diff', { class: this.diffLayout }, h('tbody', {}, rows)));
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
