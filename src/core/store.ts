import path from 'node:path';
import {
  attach as attachLink,
  deriveLane,
  detach as detachLink,
  emptyLinks,
  LANES,
  moveByHand,
  place,
  rename as renameLink,
  workItemOf,
  type Lane,
  type Links,
  type Placement,
} from './board';
import { freeTicketMd, parseJira, planIntake, taskMd, ticketMd } from './intake';
import {
  activeItems,
  addItem,
  archive as archiveRef,
  archivedItems,
  buildDetail,
  canArchive,
  emptyRegistry,
  guessItem,
  harmonize,
  looksRaw,
  parkedItems,
  refId,
  setArchivedPhase,
  sharing,
  within,
  type OpenItem,
  restore as restoreRef,
  type Detail,
  type ItemRef,
  type Registry,
} from './items';
import { stepName } from './sessions';
import type { StatusFile } from './status';
import { appendLog, logLine, parseTask, setFront, type TaskFront } from './task';
import { DONE, moveTo as moveToPhase, nextStep, normalizePhase, PHASES, phaseDone as phaseDoneMove, SPEC, type Move, type NextStep } from './flow';

/** Everything the store touches on disk goes through this, so tests can count and fake it. */
export interface FsAdapter {
  readFile(p: string): Promise<string | null>;
  /** File names in a folder; [] if it doesn't exist. */
  readdir(p: string): Promise<string[]>;
  writeFile(p: string, data: string): Promise<void>;
  remove(p: string): Promise<void>;
  mkdir(p: string): Promise<void>;
  /** Non-recursive watch; the callback gets the changed file name when known. */
  watch(p: string, cb: (file: string | null) => void): () => void;
}

export interface SessionView {
  id: string;
  name: string;
  status: StatusFile['status'];
  tab: string | null;
  external: boolean;
  cwd: string;
  phase: string | null;
  updatedAt: string;
  message: string | null;
}

/** A work item, as the sidebar next to the board shows it. */
export interface ItemView {
  id: string;
  key: string;
  title: string;
  phase: string;
  /** The fixed steps, in order (for the progress): spec, work. */
  phases: string[];
  repo: string;
  branch: string;
  /** Where its code changes happen: its own worktree, or the repo itself. */
  folder: string;
  worktree: string | null;
  /** Keys of the other open items in the same folder: they share uncommitted changes. */
  sharesWith: string[];
  next: NextStep | null;
  sessions: SessionView[];
  hasHandoff: boolean;
  /** ticket.md exists and has text (TICK-1). */
  hasTicket: boolean;
  canArchive: boolean;
  updatedAt: string;
}

/** A card on the board: one live session (ATT-1). */
export interface SessionCard {
  id: string;
  lane: Lane;
  session: SessionView;
  /** The work item it belongs to, if any. */
  item: string | null;
  key: string | null;
  phase: string | null;
  updatedAt: string;
}

/** An archived work item whose work isn't done: off the board, but still in sight. */
export interface ParkedView {
  id: string;
  key: string;
  title: string;
  repo: string;
  phase: string;
  archivedAt: string;
}

export interface BoardView {
  cards: SessionCard[];
  items: ItemView[];
  /** Archived with work left, last archived first. */
  parked: ParkedView[];
  needsMe: number;
}

export type StoreEvent =
  | { kind: 'changed' }
  | { kind: 'doc'; item: string; repo: string; key: string; rel: string }
  | { kind: 'step-ended'; item: string; session: string; phase: string | null; name: string }
  | { kind: 'needs-input'; session: string; name: string; item: string | null };

interface ItemState {
  ref: ItemRef;
  md: string;
  front: TaskFront;
  hasHandoff: boolean;
  hasTicket: boolean;
}

const hasText = (md: string | null) => !!md && md.trim().length > 0;

export interface ArchiveView {
  items: Array<ItemRef & { id: string }>;
  adhoc: Array<{ id: string; name: string; cwd: string; endedAt: string | null }>;
}

const workDir = (ref: Pick<ItemRef, 'repo' | 'key'>) => path.join(ref.repo, '.work', ref.key);

export class Store {
  registry: Registry = emptyRegistry();
  links: Links = emptyLinks();
  placements: Record<string, Placement> = {};
  /** VIEW-3: items with an md file that is new or changed since I last read it (main keeps this up to date). */
  private unread = new Set<string>();
  items = new Map<string, ItemState>();
  live = new Map<string, StatusFile>();
  /**
   * Sessions Cockpit found dead (process gone) before the hook said so, with the last status
   * time it saw. A late read of that same status must not bring the session back; a newer
   * write (a resume) does.
   */
  private dead = new Map<string, string>();
  private stops: Array<() => void> = [];
  private itemWatch = new Map<string, () => void>();
  private listeners: Array<(e: StoreEvent) => void> = [];
  watched: string[] = [];

  constructor(
    private fs: FsAdapter,
    private dataDir: string,
    private now: () => Date = () => new Date(),
  ) {}

  private p = (...parts: string[]) => path.join(this.dataDir, ...parts);
  private get sessionsDir() {
    return this.p('sessions');
  }

  on(cb: (e: StoreEvent) => void): void {
    this.listeners.push(cb);
  }
  private emit(e: StoreEvent): void {
    for (const l of this.listeners) l(e);
  }

  private async readJson<T>(file: string, fallback: T): Promise<T> {
    const raw = await this.fs.readFile(file);
    if (raw === null) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  private writeJson(file: string, data: unknown): Promise<void> {
    return this.fs.writeFile(file, JSON.stringify(data, null, 2));
  }

  // ---------- load + watch ----------

  async load(): Promise<void> {
    await this.fs.mkdir(this.sessionsDir);
    this.registry = await this.readJson(this.p('items.json'), emptyRegistry());
    this.links = { ...emptyLinks(), ...(await this.readJson(this.p('links.json'), emptyLinks())) };
    this.placements = await this.readJson(this.p('board.json'), {});
    for (const ref of activeItems(this.registry)) await this.loadItem(ref);
    await this.fillArchivedPhases();
    for (const name of await this.fs.readdir(this.sessionsDir)) {
      if (name.endsWith('.json')) await this.readSession(name, false);
    }
  }

  private async loadItem(ref: ItemRef): Promise<void> {
    const dir = workDir(ref);
    const md = await this.harmonized(ref, (await this.fs.readFile(path.join(dir, 'task.md'))) ?? '');
    const files = await this.fs.readdir(dir);
    const front = parseTask(md).front;
    this.items.set(refId(ref), {
      ref,
      md,
      front: { ...front, phase: normalizePhase(front.phase), key: front.key || ref.key, title: front.title || ref.title, repo: front.repo || ref.repo },
      hasHandoff: files.includes('handoff.md'),
      hasTicket: hasText(await this.fs.readFile(path.join(dir, 'ticket.md'))),
    });
    if (this.stops.length > 0) this.watchItem(ref);
  }

  /**
   * Archived entries from before the registry kept their step: read each one's task.md once and
   * write the step into items.json, so later starts don't open archived items again.
   */
  private async fillArchivedPhases(): Promise<boolean> {
    const missing = this.registry.items.filter((r) => r.archivedAt && !r.phase);
    if (missing.length === 0) return false;
    const mds = await Promise.all(missing.map((r) => this.fs.readFile(path.join(workDir(r), 'task.md'))));
    missing.forEach((r, i) => {
      const md = mds[i];
      this.registry = setArchivedPhase(this.registry, refId(r), normalizePhase(md === null ? DONE : parseTask(md).front.phase));
    });
    await this.writeJson(this.p('items.json'), this.registry);
    return true;
  }

  /**
   * Every item in one shape (see `harmonize`): written back only when something changed, and
   * logged when it was more than tidying.
   */
  private async harmonized(ref: ItemRef, md: string): Promise<string> {
    const dir = workDir(ref);
    const needDocs = !md || looksRaw(parseTask(md).front.title, ref.key);
    const [spec, ticket] = needDocs ? await Promise.all([this.fs.readFile(path.join(dir, 'spec.md')), this.fs.readFile(path.join(dir, 'ticket.md'))]) : [null, null];
    const h = harmonize({ key: ref.key, repo: ref.repo, md, spec, ticket });
    if (h.md === md) return md;
    const out = h.changes.length ? appendLog(h.md, logLine(this.now(), 'harmonized', h.changes.join(', '))) : h.md;
    await this.fs.writeFile(path.join(dir, 'task.md'), out);
    return out;
  }

  private async readSession(name: string, notify: boolean): Promise<void> {
    const id = name.replace(/\.json$/, '');
    const file = path.join(this.sessionsDir, name);
    const raw = await this.fs.readFile(file);
    const prev = this.live.get(id);
    if (raw === null) {
      // Moved to closed/ by the hook (SessionEnd).
      if (prev) {
        this.live.delete(id);
        this.ended(prev);
      }
      return;
    }
    let s: StatusFile;
    try {
      s = JSON.parse(raw) as StatusFile;
    } catch {
      return; // half-written; the next event fixes it
    }
    if (s.status === 'ended') {
      this.live.delete(id);
      if (prev) this.ended(prev);
      return;
    }
    const deadAt = this.dead.get(id);
    if (deadAt !== undefined && s.updatedAt <= deadAt) return;
    this.live.set(id, s);
    this.dead.delete(id);
    if (notify && s.status === 'needs-input' && prev?.status !== 'needs-input') {
      this.emit({ kind: 'needs-input', session: id, name: stepName(s, this.links.names), item: this.itemOfSession(s) });
    }
  }

  private ended(s: StatusFile): void {
    const item = this.itemOfSession(s);
    if (item) this.emit({ kind: 'step-ended', item, session: s.id, phase: s.phase, name: stepName(s, this.links.names) });
  }

  /** Watches only what's active: the data folder, the live sessions, the active work items. */
  watch(): void {
    this.watched = [this.dataDir, this.sessionsDir];
    this.stops.push(
      this.fs.watch(this.dataDir, (file) => {
        if (file === 'items.json') void this.reloadRegistry().then((changed) => changed && this.emit({ kind: 'changed' }));
      }),
      this.fs.watch(this.sessionsDir, (file) => {
        if (!file || !file.endsWith('.json')) {
          void this.rescanSessions();
          return;
        }
        void this.readSession(file, true).then(() => this.emit({ kind: 'changed' }));
      }),
    );
    for (const ref of activeItems(this.registry)) this.watchItem(ref);
  }

  /**
   * `items.json` edited outside Cockpit (by hand or by an agent): take it over, so the board
   * shows what's on disk and the next write of ours doesn't put the old list back.
   * Our own writes land here too; they change nothing, so they cost one read.
   */
  async reloadRegistry(): Promise<boolean> {
    const raw = await this.fs.readFile(this.p('items.json'));
    if (raw === null) return false;
    let next: Registry;
    try {
      next = JSON.parse(raw) as Registry;
    } catch {
      return false; // half-written; the next event brings the rest
    }
    if (!Array.isArray(next.items) || JSON.stringify(next) === JSON.stringify(this.registry)) return false;
    this.registry = next;
    const active = new Map(activeItems(next).map((r) => [refId(r), r] as const));
    for (const [id, st] of [...this.items]) {
      if (active.has(id)) continue;
      this.unwatchItem(id, st.ref);
      this.items.delete(id);
    }
    for (const [id, ref] of active) {
      const st = this.items.get(id);
      if (st) st.ref = ref;
      else await this.loadItem(ref);
    }
    await this.fillArchivedPhases();
    return true;
  }

  private async rescanSessions(): Promise<void> {
    const names = new Set((await this.fs.readdir(this.sessionsDir)).filter((n) => n.endsWith('.json')));
    for (const id of [...this.live.keys()]) if (!names.has(`${id}.json`)) await this.readSession(`${id}.json`, true);
    for (const n of names) await this.readSession(n, true);
    this.emit({ kind: 'changed' });
  }

  private watchItem(ref: ItemRef): void {
    const id = refId(ref);
    if (this.itemWatch.has(id)) return;
    const dir = workDir(ref);
    this.watched.push(dir);
    const stop = this.fs.watch(dir, (file) => {
      void (async () => {
        const st = this.items.get(id);
        if (!st) return;
        if (file === 'task.md' || file === null) {
          const md = (await this.fs.readFile(path.join(dir, 'task.md'))) ?? st.md;
          st.md = md;
          const front = parseTask(md).front;
          st.front = { ...st.front, ...front, phase: normalizePhase(front.phase) };
        }
        if (file === 'handoff.md' || file === null) st.hasHandoff = (await this.fs.readdir(dir)).includes('handoff.md');
        if (file === 'ticket.md' || file === null) st.hasTicket = hasText(await this.fs.readFile(path.join(dir, 'ticket.md')));
        if (file && file.endsWith('.md')) {
          this.emit({ kind: 'doc', item: id, repo: ref.repo, key: ref.key, rel: `.work/${ref.key}/${file}` });
        }
        this.emit({ kind: 'changed' });
      })();
    });
    this.itemWatch.set(id, stop);
  }

  private unwatchItem(id: string, ref: ItemRef): void {
    this.itemWatch.get(id)?.();
    this.itemWatch.delete(id);
    this.watched = this.watched.filter((w) => w !== workDir(ref));
  }

  close(): void {
    for (const s of this.stops) s();
    for (const s of this.itemWatch.values()) s();
    for (const s of this.workRoots.values()) s();
    this.workRoots.clear();
    this.stops = [];
    this.itemWatch.clear();
    this.watched = [];
  }

  // ---------- sessions ----------

  itemOfSession(s: Pick<StatusFile, 'id' | 'ticket' | 'cwd'> & { firstPrompt?: string | null }): string | null {
    const key = workItemOf(s, this.links);
    // Detached by me: none. Not linked at all: its folder or first prompt may say which.
    if (!key && Object.prototype.hasOwnProperty.call(this.links.attach, s.id)) return null;
    if (!key) return guessItem(s, this.openItems().filter((i) => this.items.get(i.id)!.front.phase !== DONE));
    // A key is unique enough within one repo; prefer the item whose repo holds the session.
    const matches = [...this.items.values()].filter((i) => i.ref.key === key);
    if (matches.length === 0) return null;
    const inRepo = matches.find((i) => within(s.cwd, this.folderOf(i)) || within(s.cwd, i.ref.repo));
    return refId((inRepo ?? matches[0]).ref);
  }

  liveSessions(): StatusFile[] {
    return [...this.live.values()].filter((s) => !this.dead.has(s.id));
  }

  /** Liveness found the process gone (SES-4): the session counts as closed. */
  async markEnded(id: string): Promise<void> {
    const s = this.live.get(id);
    if (!s) return;
    this.dead.set(id, s.updatedAt);
    this.live.delete(id);
    const closed: StatusFile = { ...s, status: 'ended', lastEvent: 'ProcessGone', endedAt: this.now().toISOString() };
    await this.fs.mkdir(path.join(this.sessionsDir, 'closed'));
    await this.writeJson(path.join(this.sessionsDir, 'closed', `${id}.json`), closed);
    await this.fs.remove(path.join(this.sessionsDir, `${id}.json`));
    this.ended(s);
    this.emit({ kind: 'changed' });
  }

  async closedSessions(): Promise<StatusFile[]> {
    const dir = path.join(this.sessionsDir, 'closed');
    const out: StatusFile[] = [];
    for (const n of await this.fs.readdir(dir)) {
      if (!n.endsWith('.json')) continue;
      const raw = await this.fs.readFile(path.join(dir, n));
      try {
        if (raw) out.push(JSON.parse(raw) as StatusFile);
      } catch {
        /* skip */
      }
    }
    return out;
  }

  async findSession(id: string): Promise<StatusFile | null> {
    return this.live.get(id) ?? (await this.closedSessions()).find((s) => s.id === id) ?? null;
  }

  // ---------- view ----------

  view(ownTabs: Set<string>): BoardView {
    const byItem = new Map<string, StatusFile[]>();
    const sessionItem = new Map<string, string | null>();
    for (const s of this.liveSessions()) {
      const item = this.itemOfSession(s);
      sessionItem.set(s.id, item);
      if (item) byItem.set(item, [...(byItem.get(item) ?? []), s]);
    }
    const sv = (s: StatusFile): SessionView => ({
      id: s.id,
      name: stepName(s, this.links.names),
      status: s.status,
      tab: s.tab && ownTabs.has(s.tab) ? s.tab : null,
      external: !(s.tab && ownTabs.has(s.tab)),
      cwd: s.cwd,
      phase: s.phase,
      updatedAt: s.updatedAt,
      message: s.message,
    });

    const open = this.openItems().map((i) => ({ ...i, open: this.items.get(i.id)!.front.phase !== DONE }));
    const items: ItemView[] = [];
    for (const [id, st] of this.items) {
      const sessions = byItem.get(id) ?? [];
      items.push({
        id,
        key: st.front.key,
        title: st.front.title,
        phase: st.front.phase,
        phases: PHASES,
        repo: st.ref.repo,
        branch: st.front.branch,
        folder: this.folderOf(st),
        worktree: st.front.worktree || null,
        sharesWith: sharing(open, id),
        next: nextStep(st.front.phase, st.front.key, st.hasTicket),
        sessions: sessions.map(sv),
        hasHandoff: st.hasHandoff,
        hasTicket: st.hasTicket,
        canArchive: canArchive(st.front.phase),
        updatedAt: [st.ref.archivedAt ?? '', ...sessions.map((s) => s.updatedAt)].sort().pop() ?? '',
      });
    }

    // ATT-1: every live session is its own card; its own status decides the lane.
    const placementsBefore = JSON.stringify(this.placements);
    const cards: SessionCard[] = [];
    for (const s of this.liveSessions()) {
      const id = `session:${s.id}`;
      const itemId = sessionItem.get(s.id) ?? null;
      const st = itemId ? this.items.get(itemId) : undefined;
      const pl = place(this.placements[id], deriveLane([s.status], !!itemId && this.unread.has(itemId)));
      this.placements[id] = pl;
      cards.push({ id, lane: pl.lane, session: sv(s), item: st ? itemId : null, key: st?.front.key ?? null, phase: st?.front.phase ?? null, updatedAt: s.updatedAt });
    }
    // Forget placements of cards that left the board.
    const ids = new Set(cards.map((c) => c.id));
    for (const k of Object.keys(this.placements)) if (!ids.has(k)) delete this.placements[k];
    if (JSON.stringify(this.placements) !== placementsBefore) void this.writeJson(this.p('board.json'), this.placements);

    cards.sort((a, b) => LANES.indexOf(a.lane) - LANES.indexOf(b.lane) || b.updatedAt.localeCompare(a.updatedAt) || a.session.name.localeCompare(b.session.name));
    // Open first, done last; within each the one touched last on top.
    items.sort((a, b) => Number(a.phase === DONE) - Number(b.phase === DONE) || b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key));
    const parked: ParkedView[] = parkedItems(this.registry)
      .map((r) => ({ id: refId(r), key: r.key, title: r.title, repo: r.repo, phase: normalizePhase(r.phase), archivedAt: r.archivedAt! }))
      .sort((a, b) => b.archivedAt.localeCompare(a.archivedAt) || a.key.localeCompare(b.key));
    return { cards, items, parked, needsMe: cards.filter((c) => c.lane === 'needs-me').length };
  }

  /** Where an item's code changes happen: its own worktree, or its repo. */
  folderOf(st: Pick<ItemState, 'ref' | 'front'>): string {
    return st.front.worktree || st.ref.repo;
  }

  private openItems(): OpenItem[] {
    return [...this.items].map(([id, st]) => ({ id, key: st.ref.key, repo: st.ref.repo, folder: this.folderOf(st) }));
  }

  /**
   * The work item a new session in `folder` joins: the item whose own worktree it is, or the one
   * open item of that repo. With several open there, none: I pick by starting it from the item.
   */
  itemIn(folder: string): string | null {
    const open = this.openItems().filter((i) => this.items.get(i.id)!.front.phase !== DONE);
    const own = open.filter((i) => i.folder !== i.repo && within(folder, i.folder));
    if (own.length === 1) return own[0].id;
    const here = open.filter((i) => i.folder === i.repo && within(folder, i.repo));
    return here.length === 1 ? here[0].id : null;
  }

  /**
   * task.md as it is on disk now. Skills append their own log lines, so the cached copy can be a
   * moment behind the watcher; writing from it would drop their line.
   */
  private async freshTask(st: { ref: Parameters<typeof workDir>[0]; md: string }): Promise<string> {
    return (await this.fs.readFile(path.join(workDir(st.ref), 'task.md'))) ?? st.md;
  }

  /** The item works in its own worktree from now on (or back in the repo with null). */
  async setWorktree(item: string, folder: string | null, branch?: string): Promise<boolean> {
    const st = this.items.get(item);
    if (!st) return false;
    const values = { worktree: folder ?? '', ...(branch ? { branch } : {}) };
    let md = setFront(await this.freshTask(st), values);
    md = appendLog(md, logLine(this.now(), folder ? `own worktree · ${folder}` : 'back in the repo'));
    await this.fs.writeFile(path.join(workDir(st.ref), 'task.md'), md);
    st.md = md;
    st.front = { ...st.front, ...values };
    this.emit({ kind: 'changed' });
    return true;
  }

  /** Front-matter values set from outside a step (IDE-5: where a spec-kit item reads its feature). */
  async setFrontOf(item: string, values: Record<string, string>): Promise<boolean> {
    const st = this.items.get(item);
    if (!st) return false;
    const md = setFront(await this.freshTask(st), values);
    await this.fs.writeFile(path.join(workDir(st.ref), 'task.md'), md);
    st.md = md;
    st.front = { ...st.front, ...values, phase: normalizePhase(values.phase ?? st.front.phase) };
    this.emit({ kind: 'changed' });
    return true;
  }

  // ---------- discovery: every .work folder is a work item, however it was made ----------

  private workRoots = new Map<string, () => void>();

  /**
   * Finds the work items in these folders' `.work/` that the board doesn't know yet (made by an
   * agent, on another machine, by hand) and puts them on it. Archived ones stay archived. Reads
   * folder listings, plus each new item once.
   */
  async discover(folders: string[]): Promise<string[]> {
    const found: string[] = [];
    const seen = new Set<string>();
    for (const folder of folders) {
      const repo = path.resolve(folder);
      if (seen.has(repo.toLowerCase())) continue;
      seen.add(repo.toLowerCase());
      const keys = await this.fs.readdir(path.join(repo, '.work'));
      if (keys.length === 0) continue;
      this.watchRoot(repo);
      for (const key of keys) {
        if (key.startsWith('.') || this.isRegistered(repo, key)) continue;
        const files = await this.fs.readdir(path.join(repo, '.work', key));
        if (!files.some((f) => /\.md$/i.test(f))) continue;
        this.registry = addItem(this.registry, { key, repo, title: key });
        await this.loadItem({ key, repo, title: key, archivedAt: null });
        const st = this.items.get(refId({ key, repo }));
        if (st) this.registry = addItem(this.registry, { key, repo, title: st.front.title });
        found.push(key);
      }
    }
    if (found.length) {
      await this.writeJson(this.p('items.json'), this.registry);
      this.emit({ kind: 'changed' });
    }
    return found;
  }

  /** A new folder in a known `.work/` shows up on the board by itself. */
  private watchRoot(repo: string): void {
    if (this.stops.length === 0 || this.workRoots.has(repo.toLowerCase())) return;
    const dir = path.join(repo, '.work');
    this.watched.push(dir);
    let t: ReturnType<typeof setTimeout> | undefined;
    const stop = this.fs.watch(dir, () => {
      clearTimeout(t);
      // An agent makes the folder, then its files: look once it has settled.
      t = setTimeout(() => void this.discover([repo]), 300);
    });
    this.workRoots.set(repo.toLowerCase(), () => {
      clearTimeout(t);
      stop();
    });
  }

  // ---------- mutations ----------

  async moveCard(cardId: string, lane: Lane): Promise<void> {
    const prev = this.placements[cardId];
    this.placements[cardId] = moveByHand(prev, lane, prev?.derived ?? lane);
    await this.writeJson(this.p('board.json'), this.placements);
    this.emit({ kind: 'changed' });
  }

  private async saveLinks(): Promise<void> {
    await this.writeJson(this.p('links.json'), this.links);
    this.emit({ kind: 'changed' });
  }
  async attach(sessionId: string, item: string): Promise<void> {
    const st = this.items.get(item);
    if (!st) return;
    this.links = attachLink(this.links, sessionId, st.ref.key);
    await this.saveLinks();
  }
  async detach(sessionId: string): Promise<void> {
    this.links = detachLink(this.links, sessionId);
    await this.saveLinks();
  }
  async rename(sessionId: string, name: string): Promise<void> {
    this.links = renameLink(this.links, sessionId, name);
    await this.saveLinks();
  }

  private async applyMove(item: string, move: Move | null, note?: string): Promise<boolean> {
    const st = this.items.get(item);
    if (!st || !move) return false;
    let md = setFront(await this.freshTask(st), { phase: move.phase });
    md = appendLog(md, logLine(this.now(), move.what, note));
    await this.fs.writeFile(path.join(workDir(st.ref), 'task.md'), md);
    st.md = md;
    st.front = { ...st.front, phase: move.phase };
    this.emit({ kind: 'changed' });
    return true;
  }

  /** FLOW-2, FLOW-3: spec approved → work, done → done. Nothing checks the move. */
  phaseDone(item: string, note?: string): Promise<boolean> {
    const st = this.items.get(item);
    if (!st) return Promise.resolve(false);
    return this.applyMove(item, phaseDoneMove(st.front.phase), note);
  }
  moveTo(item: string, phase: string, note?: string): Promise<boolean> {
    const st = this.items.get(item);
    if (!st) return Promise.resolve(false);
    return this.applyMove(item, moveToPhase(st.front.phase, phase), note);
  }

  /** VIEW-3: main tells the store whether an item has a doc I haven't read as it is now. */
  setUnread(item: string, unread: boolean): void {
    if (this.unread.has(item) === unread) return;
    if (unread) this.unread.add(item);
    else this.unread.delete(item);
    this.emit({ kind: 'changed' });
  }

  /** Logs something that isn't a phase move (a hand-off, a tool run). */
  async log(item: string, what: string, note?: string): Promise<void> {
    const st = this.items.get(item);
    if (!st) return;
    const md = appendLog(await this.freshTask(st), logLine(this.now(), what, note));
    await this.fs.writeFile(path.join(workDir(st.ref), 'task.md'), md);
    st.md = md;
  }

  async archive(item: string): Promise<boolean> {
    const st = this.items.get(item);
    if (!st || !canArchive(st.front.phase)) return false;
    this.registry = archiveRef(this.registry, item, this.now().toISOString(), st.front.title, st.front.phase);
    await this.writeJson(this.p('items.json'), this.registry);
    this.items.delete(item);
    this.unwatchItem(item, st.ref);
    this.emit({ kind: 'changed' });
    return true;
  }

  /** Cancel: off the board in any phase, logged, restorable from the archive like any archived item. */
  async cancel(item: string, note?: string): Promise<boolean> {
    const st = this.items.get(item);
    if (!st) return false;
    await this.log(item, `${st.front.phase} · cancelled`, note);
    this.registry = archiveRef(this.registry, item, this.now().toISOString(), st.front.title, st.front.phase);
    await this.writeJson(this.p('items.json'), this.registry);
    this.items.delete(item);
    this.unwatchItem(item, st.ref);
    this.emit({ kind: 'changed' });
    return true;
  }

  async restore(item: string): Promise<void> {
    this.registry = restoreRef(this.registry, item);
    await this.writeJson(this.p('items.json'), this.registry);
    const ref = this.registry.items.find((i) => refId(i) === item);
    if (ref) await this.loadItem(ref);
    this.emit({ kind: 'changed' });
  }

  /** A parked item is finished after all: done in its task.md, and no longer parked. It stays archived. */
  async parkedDone(item: string, note?: string): Promise<boolean> {
    const ref = this.registry.items.find((i) => refId(i) === item && i.archivedAt);
    if (!ref) return false;
    const file = path.join(workDir(ref), 'task.md');
    const md = await this.fs.readFile(file);
    if (md !== null) await this.fs.writeFile(file, appendLog(setFront(md, { phase: DONE }), logLine(this.now(), 'work · done', note ?? 'while parked')));
    this.registry = setArchivedPhase(this.registry, item, DONE);
    await this.writeJson(this.p('items.json'), this.registry);
    this.emit({ kind: 'changed' });
    return true;
  }

  async archiveView(): Promise<ArchiveView> {
    const closed = await this.closedSessions();
    const adhoc = closed
      .filter((s) => !workItemOf(s, this.links))
      .sort((a, b) => (b.endedAt ?? b.updatedAt).localeCompare(a.endedAt ?? a.updatedAt))
      .map((s) => ({ id: s.id, name: stepName(s, this.links.names), cwd: s.cwd, endedAt: s.endedAt }));
    return { items: archivedItems(this.registry).map((i) => ({ ...i, id: refId(i) })), adhoc };
  }

  async detail(item: string): Promise<(Detail & { front: TaskFront; repo: string }) | null> {
    const st = this.items.get(item);
    if (!st) return null;
    const mine = (s: StatusFile) => this.itemOfSession(s) === item;
    const closed = (await this.closedSessions()).filter(mine);
    return { ...buildDetail(this.liveSessions().filter(mine), closed, st.md, this.links.names), front: st.front, repo: st.ref.repo };
  }

  item(id: string): ItemState | undefined {
    return this.items.get(id);
  }

  // ---------- intake (FLOW-1, FLOW-2) ----------

  /** Keys of the work item folders in a repo, archived ones included. */
  async keysIn(repo: string): Promise<string[]> {
    return this.fs.readdir(path.join(repo, '.work'));
  }

  /**
   * New work item from any text: a pasted Jira ticket, a prompt, a note, or nothing at all
   * (then the title, or a made-up key, names it).
   */
  async intake(o: { text: string; title?: string; repo: string; branch: string; base: string }): Promise<{ ok: true; item: string; key: string } | { ok: false; error: string }> {
    const plan = planIntake(o.text, o.title ?? '', path.basename(o.repo), await this.keysIn(o.repo));
    const dir = workDir({ repo: o.repo, key: plan.key });
    if (plan.exists) {
      const open = this.registry.items.find((i) => !i.archivedAt && refId(i) === refId({ repo: o.repo, key: plan.key }));
      if (open && !plan.ticket) return { ok: true, item: refId(open), key: plan.key };
      if (open) return { ok: false, error: `This folder is the worktree of ${plan.key}. Open ${plan.key} and send it your text there.` };
    }
    if ((await this.fs.readFile(path.join(dir, 'task.md'))) !== null) {
      return { ok: false, error: `${plan.key} already exists in this repo: it is on the board, or in the archive.` };
    }
    const now = this.now();
    const today = now.toISOString().slice(0, 10);
    await this.fs.mkdir(dir);
    if (plan.fromJira) await this.fs.writeFile(path.join(dir, 'ticket.md'), ticketMd({ ...parseJira(o.text)!, title: plan.title }, today));
    else if (plan.ticket) await this.fs.writeFile(path.join(dir, 'ticket.md'), freeTicketMd(plan.key, plan.title, plan.ticket, today));
    await this.fs.writeFile(
      path.join(dir, 'task.md'),
      taskMd({ key: plan.key, title: plan.title }, { phase: SPEC, repo: o.repo, branch: o.branch, base: o.base, logLine: logLine(now, 'intake') }),
    );
    const r = await this.addExisting(o.repo, plan.key, plan.title);
    return { ...r, key: plan.key };
  }

  async addExisting(repo: string, key: string, title: string): Promise<{ ok: true; item: string }> {
    const ref = { key, repo, title };
    this.registry = addItem(this.registry, ref);
    await this.writeJson(this.p('items.json'), this.registry);
    await this.loadItem({ ...ref, archivedAt: null });
    this.emit({ kind: 'changed' });
    return { ok: true, item: refId(ref) };
  }

  isRegistered(repo: string, key: string): boolean {
    return this.registry.items.some((i) => refId(i) === refId({ repo, key }));
  }
}
