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
  holdsSlot,
  itemStatus,
  refId,
  slotHolders,
  slotOf,
  type ItemStatus,
  restore as restoreRef,
  type Detail,
  type ItemRef,
  type Registry,
} from './items';
import { stepName } from './sessions';
import type { StatusFile } from './status';
import { appendLog, logLine, parseTask, setFront, type TaskFront } from './task';
import {
  DEFAULT_WORKFLOW,
  findPhase,
  findTrack,
  isReviewPhase,
  moveTo as moveToPhase,
  nextStep,
  parseWorkflow,
  phaseDone as phaseDoneMove,
  switchTrack as switchTrackMove,
  type Move,
  type NextStep,
  type Workflow,
} from './workflow';

/** Everything the store touches on disk goes through this, so tests can count and fake it. */
/** Result of a phase's `auto:` check; `note` is logged (first line). */
export interface AutoResult {
  pass: boolean;
  note: string;
}
export type AutoRunner = (command: string, repo: string, key: string) => Promise<AutoResult>;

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
  track: string;
  phase: string;
  /** The phases of its track, in order (for the progress). */
  phases: string[];
  repo: string;
  branch: string;
  /** WIP-1: one active item per repo and branch; the rest wait in the backlog. */
  status: ItemStatus;
  /** The other items active on the same repo and branch (should be none). */
  crowdedBy: string[];
  next: NextStep | null;
  sessions: SessionView[];
  hasHandoff: boolean;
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

export interface BoardView {
  cards: SessionCard[];
  items: ItemView[];
  needsMe: number;
  workflowError: string | null;
  tracks: Array<{ id: string; phases: string[] }>;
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
}

export interface ArchiveView {
  items: Array<ItemRef & { id: string }>;
  adhoc: Array<{ id: string; name: string; cwd: string; endedAt: string | null }>;
}

const workDir = (ref: Pick<ItemRef, 'repo' | 'key'>) => path.join(ref.repo, '.work', ref.key);

export class Store {
  registry: Registry = emptyRegistry();
  links: Links = emptyLinks();
  placements: Record<string, Placement> = {};
  workflow: Workflow = { tracks: [] };
  workflowError: string | null = null;
  private repoWorkflows = new Map<string, Workflow>();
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
  private autoRunner: AutoRunner | null = null;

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
    await this.loadWorkflow();
    for (const ref of activeItems(this.registry)) await this.loadItem(ref);
    for (const name of await this.fs.readdir(this.sessionsDir)) {
      if (name.endsWith('.json')) await this.readSession(name, false);
    }
  }

  async loadWorkflow(): Promise<void> {
    let text = await this.fs.readFile(this.p('workflow.yaml'));
    if (text === null) {
      text = DEFAULT_WORKFLOW;
      await this.fs.writeFile(this.p('workflow.yaml'), text);
    }
    const r = parseWorkflow(text);
    // A broken file keeps the last good version active.
    if (r.ok) {
      this.workflow = r.workflow;
      this.workflowError = null;
    } else {
      this.workflowError = `workflow.yaml ${r.error}`;
    }
  }

  private async loadRepoWorkflow(repo: string): Promise<void> {
    const text = await this.fs.readFile(path.join(repo, '.work', 'workflow.yaml'));
    if (text === null) {
      this.repoWorkflows.delete(repo.toLowerCase());
      return;
    }
    const r = parseWorkflow(text);
    if (r.ok) this.repoWorkflows.set(repo.toLowerCase(), r.workflow);
    else this.workflowError = `${repo}\\.work\\workflow.yaml ${r.error}`;
  }

  workflowFor(repo: string): Workflow {
    return this.repoWorkflows.get(repo.toLowerCase()) ?? this.workflow;
  }

  private async loadItem(ref: ItemRef): Promise<void> {
    const dir = workDir(ref);
    const md = (await this.fs.readFile(path.join(dir, 'task.md'))) ?? '';
    const files = await this.fs.readdir(dir);
    const front = parseTask(md).front;
    this.items.set(refId(ref), {
      ref,
      md,
      front: { ...front, key: front.key || ref.key, title: front.title || ref.title, repo: front.repo || ref.repo },
      hasHandoff: files.includes('handoff.md'),
    });
    if (!this.repoWorkflows.has(ref.repo.toLowerCase())) await this.loadRepoWorkflow(ref.repo);
    if (this.stops.length > 0) this.watchItem(ref);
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
        if (file === 'workflow.yaml') void this.loadWorkflow().then(() => this.emit({ kind: 'changed' }));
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
          st.front = { ...st.front, ...parseTask(md).front };
        }
        if (file === 'handoff.md' || file === null) st.hasHandoff = (await this.fs.readdir(dir)).includes('handoff.md');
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
    this.stops = [];
    this.itemWatch.clear();
    this.watched = [];
  }

  // ---------- sessions ----------

  itemOfSession(s: Pick<StatusFile, 'id' | 'ticket' | 'cwd'>): string | null {
    const key = workItemOf(s, this.links);
    if (!key) return null;
    // A key is unique enough within one repo; prefer the item whose repo holds the session.
    const matches = [...this.items.values()].filter((i) => i.ref.key === key);
    if (matches.length === 0) return null;
    const cwd = s.cwd.toLowerCase();
    const inRepo = matches.find((i) => cwd.startsWith(i.ref.repo.toLowerCase()));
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

    const slots = this.slotItems();
    const items: ItemView[] = [];
    for (const [id, st] of this.items) {
      const sessions = byItem.get(id) ?? [];
      const wf = this.workflowFor(st.ref.repo);
      const mine = slots.find((x) => x.id === id)!;
      items.push({
        id,
        key: st.front.key,
        title: st.front.title,
        track: st.front.track,
        phase: st.front.phase,
        phases: findTrack(wf, st.front.track)?.phases.map((p) => p.id) ?? [],
        repo: st.ref.repo,
        branch: st.front.branch,
        status: mine.status,
        crowdedBy: holdsSlot(mine) ? slotHolders(slots, id, mine.slot) : [],
        next: nextStep(wf, st.front.track, st.front.phase, st.front.key),
        sessions: sessions.map(sv),
        hasHandoff: st.hasHandoff,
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
      const review = st ? isReviewPhase(this.workflowFor(st.ref.repo), st.front.track, st.front.phase) : false;
      const pl = place(this.placements[id], deriveLane([s.status], review));
      this.placements[id] = pl;
      cards.push({ id, lane: pl.lane, session: sv(s), item: st ? itemId : null, key: st?.front.key ?? null, phase: st?.front.phase ?? null, updatedAt: s.updatedAt });
    }
    // Forget placements of cards that left the board.
    const ids = new Set(cards.map((c) => c.id));
    for (const k of Object.keys(this.placements)) if (!ids.has(k)) delete this.placements[k];
    if (JSON.stringify(this.placements) !== placementsBefore) void this.writeJson(this.p('board.json'), this.placements);

    cards.sort((a, b) => LANES.indexOf(a.lane) - LANES.indexOf(b.lane) || b.updatedAt.localeCompare(a.updatedAt) || a.session.name.localeCompare(b.session.name));
    // Active first, then the backlog; within each the one touched last on top.
    items.sort((a, b) => Number(a.status === 'backlog') - Number(b.status === 'backlog') || b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key));
    const wf = this.workflow;
    return {
      cards,
      items,
      needsMe: cards.filter((c) => c.lane === 'needs-me').length,
      workflowError: this.workflowError,
      tracks: wf.tracks.map((t) => ({ id: t.id, phases: t.phases.map((p) => p.id) })),
    };
  }

  private slotItems() {
    return [...this.items].map(([id, st]) => ({ id, slot: slotOf(st.ref.repo, st.front.branch), status: itemStatus(st.front), phase: st.front.phase }));
  }

  /** WIP-1: the items in the way of `item` becoming (or staying) the only active one on its branch. */
  blockers(item: string): string[] {
    const st = this.items.get(item);
    if (!st) return [];
    return slotHolders(this.slotItems(), item, slotOf(st.ref.repo, st.front.branch));
  }

  /** The active work item of a folder (a repo or a worktree), for attaching new sessions. */
  activeItemIn(folder: string): string | null {
    const norm = (x: string) => x.toLowerCase().replace(/[\\/]+$/, '');
    const f = norm(folder);
    const hit = this.slotItems().find((x) => holdsSlot(x) && norm(this.items.get(x.id)!.ref.repo) === f);
    return hit?.id ?? null;
  }

  /**
   * task.md as it is on disk now. Skills append their own log lines, so the cached copy can be a
   * moment behind the watcher; writing from it would drop their line.
   */
  private async freshTask(st: { ref: Parameters<typeof workDir>[0]; md: string }): Promise<string> {
    return (await this.fs.readFile(path.join(workDir(st.ref), 'task.md'))) ?? st.md;
  }

  private async setStatus(item: string, status: ItemStatus, what: string): Promise<void> {
    const st = this.items.get(item);
    if (!st || itemStatus(st.front) === status) return;
    let md = setFront(await this.freshTask(st), { state: status });
    md = appendLog(md, logLine(this.now(), what));
    await this.fs.writeFile(path.join(workDir(st.ref), 'task.md'), md);
    st.md = md;
    st.front = { ...st.front, state: status };
  }

  /** Back to the backlog: phase, docs and log stay; it just stops holding the branch. */
  async park(item: string): Promise<boolean> {
    if (!this.items.has(item)) return false;
    await this.setStatus(item, 'backlog', 'parked');
    this.emit({ kind: 'changed' });
    return true;
  }

  /**
   * Makes `item` the active one on its branch. With others in the way it does nothing and
   * names them, unless `parkOthers`: then they go to the backlog first.
   */
  async activate(item: string, parkOthers = false): Promise<{ ok: boolean; blockers: string[] }> {
    if (!this.items.has(item)) return { ok: false, blockers: [] };
    const blockers = this.blockers(item);
    if (blockers.length && !parkOthers) return { ok: false, blockers };
    const key = this.items.get(item)!.front.key;
    for (const b of blockers) await this.setStatus(b, 'backlog', `parked for ${key}`);
    await this.setStatus(item, 'active', 'started');
    this.emit({ kind: 'changed' });
    return { ok: true, blockers };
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
    let md = setFront(await this.freshTask(st), { track: move.track, phase: move.phase });
    md = appendLog(md, logLine(this.now(), move.what, note));
    await this.fs.writeFile(path.join(workDir(st.ref), 'task.md'), md);
    st.md = md;
    st.front = { ...st.front, track: move.track, phase: move.phase };
    this.emit({ kind: 'changed' });
    return true;
  }

  async phaseDone(item: string, note?: string): Promise<boolean> {
    const st = this.items.get(item);
    if (!st) return false;
    const ok = await this.applyMove(item, phaseDoneMove(this.workflowFor(st.ref.repo), st.front.track, st.front.phase), note);
    if (ok) await this.runAuto(item);
    return ok;
  }

  /** Sets who runs a phase's `auto:` check (main: Cockpit's CLI in-process or a shell command). */
  setAutoRunner(run: AutoRunner | null): void {
    this.autoRunner = run;
  }

  /**
   * "Phase done" landed on a phase with an `auto:` check: run it. It passes → the phase is
   * passed and logged, and the next one is checked too. It fails → the phase stays, and the
   * log says why, so the card's skill button is the next step.
   */
  private async runAuto(item: string): Promise<void> {
    for (let i = 0; i < 10 && this.autoRunner; i++) {
      const st = this.items.get(item);
      if (!st) return;
      const wf = this.workflowFor(st.ref.repo);
      const p = findPhase(wf, st.front.track, st.front.phase);
      if (!p?.auto) return;
      let r: AutoResult;
      try {
        r = await this.autoRunner(p.auto, st.ref.repo, st.ref.key);
      } catch (e) {
        r = { pass: false, note: `auto check failed to run: ${String((e as Error)?.message ?? e)}` };
      }
      const note = r.note.split('\n')[0].trim();
      if (!r.pass) {
        await this.log(item, `${p.id} · auto check`, note);
        return;
      }
      const move = phaseDoneMove(wf, st.front.track, st.front.phase);
      if (!(await this.applyMove(item, { ...move, what: move.what.replace(' · done', ' · auto-passed') }, note))) return;
    }
  }
  moveTo(item: string, phase: string, note?: string): Promise<boolean> {
    const st = this.items.get(item);
    if (!st) return Promise.resolve(false);
    return this.applyMove(item, moveToPhase(this.workflowFor(st.ref.repo), st.front.track, st.front.phase, phase), note);
  }
  switchTrack(item: string, track: string, note?: string): Promise<boolean> {
    const st = this.items.get(item);
    if (!st) return Promise.resolve(false);
    return this.applyMove(item, switchTrackMove(this.workflowFor(st.ref.repo), st.front, track), note);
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
    this.registry = archiveRef(this.registry, item, this.now().toISOString(), st.front.title);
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
    this.registry = archiveRef(this.registry, item, this.now().toISOString(), st.front.title);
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
  async intake(o: { text: string; title?: string; repo: string; track: string; branch: string; base: string }): Promise<{ ok: true; item: string; key: string; status: ItemStatus } | { ok: false; error: string }> {
    const plan = planIntake(o.text, o.title ?? '', path.basename(o.repo), await this.keysIn(o.repo));
    const wf = this.workflowFor(o.repo);
    const track = findTrack(wf, o.track);
    if (!track) return { ok: false, error: `Unknown track "${o.track}".` };
    const dir = workDir({ repo: o.repo, key: plan.key });
    if ((await this.fs.readFile(path.join(dir, 'task.md'))) !== null) {
      return { ok: false, error: `${plan.key} already exists in this repo. Pick it under "Existing".` };
    }
    const now = this.now();
    const today = now.toISOString().slice(0, 10);
    await this.fs.mkdir(dir);
    if (plan.fromJira) await this.fs.writeFile(path.join(dir, 'ticket.md'), ticketMd({ ...parseJira(o.text)!, title: plan.title }, today));
    else if (plan.ticket) await this.fs.writeFile(path.join(dir, 'ticket.md'), freeTicketMd(plan.key, plan.title, plan.ticket, today));
    await this.fs.writeFile(
      path.join(dir, 'task.md'),
      taskMd({ key: plan.key, title: plan.title }, { track: track.id, phase: track.phases[0].id, repo: o.repo, branch: o.branch, base: o.base, logLine: logLine(now, `intake · track ${track.id}`) }),
    );
    const r = await this.addExisting(o.repo, plan.key, plan.title);
    // WIP-1: with another item active on this branch the new one waits in the backlog.
    const backlog = this.blockers(r.item).length > 0;
    if (backlog) await this.setStatus(r.item, 'backlog', 'backlog · branch busy');
    return { ...r, key: plan.key, status: backlog ? ('backlog' as const) : ('active' as const) };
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
