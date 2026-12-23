import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync, existsSync, readdirSync, mkdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installHook, installStatusLine, uninstallHook } from './hookFile';
import { HOOK_MARK, statusLineCommand } from './hookInstall';
import { UsageScanner } from './usageScan';
import { nodeFs } from './nodeFs';
import { addWorktree, commitAll, pendingChanges, repoDiff, worktrees } from './git';
import { scanFiles } from './secrets';
import { Store, type FsAdapter } from './store';
import { refId } from './items';
import { runCli } from '../cli/cli';

const refIdOf = (repo: string, key: string) => refId({ repo, key });
import type { StatusFile } from './status';

const tmp = (name: string) => mkdtempSync(path.join(tmpdir(), `cockpit-${name}-`));
let hook = '';

beforeAll(async () => {
  const out = tmp('hookbuild');
  hook = path.join(out, `${HOOK_MARK}.js`);
  await build({ entryPoints: [path.resolve(__dirname, '../hook/hook.ts')], outfile: hook, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
});

function runHook(input: string, env: Record<string, string>): Promise<{ code: number | null; ms: number }> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    // Without the COCKPIT_* of the shell running the tests (a Cockpit tab sets them).
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('COCKPIT_')));
    const p = spawn(process.execPath, [hook], { env: { ...base, ...env }, stdio: ['pipe', 'ignore', 'ignore'] });
    p.on('exit', (code) => resolve({ code, ms: performance.now() - t0 }));
    p.stdin.end(input);
  });
}

const ev = (event: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ session_id: 'sess-1', hook_event_name: event, cwd: 'C:\\repo', transcript_path: 'C:\\t.jsonl', ...extra });

describe('hook script', () => {
  it('writes the right status for each of the 5 events, survives broken input and is fast', async () => {
    const data = tmp('hook');
    const env = { COCKPIT_DATA: data };
    const file = path.join(data, 'sessions', 'sess-1.json');
    const read = () => JSON.parse(readFileSync(file, 'utf8')) as StatusFile;

    await runHook(ev('SessionStart'), env);
    expect(read().status).toBe('ready');
    await runHook(ev('UserPromptSubmit', { prompt: 'write the tests' }), env);
    expect(read()).toMatchObject({ status: 'working', firstPrompt: 'write the tests' });
    await runHook(ev('Notification', { message: 'Claude needs your permission' }), env);
    expect(read()).toMatchObject({ status: 'needs-input', message: 'Claude needs your permission' });
    await runHook(ev('Stop'), env);
    expect(read().status).toBe('ready');
    await runHook(ev('SessionEnd'), env);
    expect(existsSync(file)).toBe(false);
    const closed = JSON.parse(readFileSync(path.join(data, 'sessions', 'closed', 'sess-1.json'), 'utf8')) as StatusFile;
    expect(closed).toMatchObject({ status: 'ended', firstPrompt: 'write the tests' });

    const broken = tmp('hook-broken');
    expect((await runHook('{not json', { COCKPIT_DATA: broken })).code).toBe(0);
    expect((await runHook('', { COCKPIT_DATA: broken })).code).toBe(0);
    expect((await runHook(JSON.stringify({ session_id: '../evil', hook_event_name: 'Stop' }), { COCKPIT_DATA: broken })).code).toBe(0);
    expect(existsSync(path.join(broken, 'sessions'))).toBe(false);

    const times: number[] = [];
    for (let i = 0; i < 10; i++) times.push((await runHook(ev(i % 2 ? 'Stop' : 'UserPromptSubmit', { prompt: 'x' }), env)).ms);
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    // A marrow checks its changes in the background of a busy PC: how fast says nothing there.
    if (!process.env.MARROW_CHECK) expect(avg).toBeLessThan(150);
  });

  it('writes the work item and phase of a session Cockpit started', async () => {
    const data = tmp('hook-env');
    await runHook(ev('SessionStart'), { COCKPIT_DATA: data, COCKPIT_TICKET: 'COCKPIT-1', COCKPIT_PHASE: 'testplan', COCKPIT_TAB: 't1' });
    const s = JSON.parse(readFileSync(path.join(data, 'sessions', 'sess-1.json'), 'utf8')) as StatusFile;
    expect(s).toMatchObject({ ticket: 'COCKPIT-1', phase: 'testplan', tab: 't1' });
  });

  it('as the status line, records the plan limits and prints them', async () => {
    const data = tmp('hook-status');
    const input = JSON.stringify({
      session_id: 's',
      model: { id: 'claude-opus-5-5' },
      rate_limits: { five_hour: { used_percentage: 34.4, resets_at: 1795000000 }, seven_day: { used_percentage: 12, resets_at: 1795400000 } },
    });
    const out = await new Promise<string>((resolve) => {
      const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('COCKPIT_')));
      const p = spawn(process.execPath, [hook, '--statusline'], { env: { ...base, COCKPIT_DATA: data } });
      let text = '';
      p.stdout.on('data', (c) => (text += c));
      p.on('close', () => resolve(text));
      p.stdin.end(input);
    });
    expect(out).toBe('5h 34% · wk 12%');
    const saved = JSON.parse(readFileSync(path.join(data, 'rate-limits.json'), 'utf8'));
    expect(saved.fiveHour).toEqual({ pct: 34.4, resetsAt: new Date(1795000000 * 1000).toISOString() });
    expect(saved.week.pct).toBe(12);
    // A status line call is no session event: no session files.
    expect(existsSync(path.join(data, 'sessions'))).toBe(false);
  });

  it('bundles nothing but fs, path and os', () => {
    const src = readFileSync(hook, 'utf8');
    const required = [...src.matchAll(/require\(["']([^"']+)["']\)/g)].map((m) => m[1].replace(/^node:/, ''));
    expect(new Set(required)).toEqual(new Set(['fs', 'os', 'path']));
  });
});

describe('installing the hook', () => {
  it('keeps the hooks and settings I already have, and adds ours once', async () => {
    const dir = tmp('settings');
    const file = path.join(dir, 'settings.json');
    const mine = {
      model: 'opus',
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: 'powershell.exe -File Kanban-Hook.ps1' }] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard.cmd' }] }],
      },
    };
    writeFileSync(file, JSON.stringify(mine));
    const cmd = `"node" "C:\\x\\${HOOK_MARK}.js"`;
    expect(await installHook(file, cmd)).toBe('installed');
    expect(await installHook(file, cmd)).toBe('already');
    const s = JSON.parse(readFileSync(file, 'utf8'));
    expect(s.model).toBe('opus');
    expect(s.hooks.PreToolUse).toEqual(mine.hooks.PreToolUse);
    expect(s.hooks.SessionStart.flatMap((g: { hooks: Array<{ command: string }> }) => g.hooks.map((h) => h.command))).toEqual([
      'powershell.exe -File Kanban-Hook.ps1',
      cmd,
    ]);
    for (const e of ['UserPromptSubmit', 'Notification', 'Stop', 'SessionEnd']) expect(s.hooks[e]).toHaveLength(1);
    expect(JSON.parse(readFileSync(`${file}.before-cockpit`, 'utf8'))).toEqual(mine);
    await uninstallHook(file);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(mine);
  });

  it('sets our status line only where there is none, and takes it out again', async () => {
    const file = path.join(tmp('statusline'), 'settings.json');
    writeFileSync(file, JSON.stringify({ model: 'opus' }));
    const cmd = statusLineCommand('node', `C:\\x\\${HOOK_MARK}.js`);
    expect(await installStatusLine(file, cmd)).toBe('installed');
    expect(await installStatusLine(file, cmd)).toBe('already');
    expect(JSON.parse(readFileSync(file, 'utf8')).statusLine).toEqual({ type: 'command', command: cmd, padding: 0 });
    // A newer Cockpit path replaces our old entry.
    expect(await installStatusLine(file, statusLineCommand('node', `D:\\y\\${HOOK_MARK}.js`))).toBe('installed');
    await uninstallHook(file);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });

    const mine = { statusLine: { type: 'command', command: 'my-statusline.cmd' } };
    writeFileSync(file, JSON.stringify(mine));
    expect(await installStatusLine(file, cmd)).toBe('other');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(mine);
  });

  it('leaves a settings file alone that isn’t valid JSON', async () => {
    const file = path.join(tmp('settings-bad'), 'settings.json');
    writeFileSync(file, '{ broken');
    expect(await installHook(file, 'x')).toBe('unreadable');
    expect(readFileSync(file, 'utf8')).toBe('{ broken');
  });
});

describe('reading usage from transcripts', () => {
  const line = (id: string, out: number) =>
    JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), cwd: 'C:\\Projekte\\cockpit', requestId: `r-${id}`, message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: out } } }) + '\n';

  it('reads sub-agent transcripts too, then only what was added, waiting for an unfinished line', async () => {
    const dir = tmp('usage');
    mkdirSync(path.join(dir, 'C--x', 'sess', 'subagents'), { recursive: true });
    const main = path.join(dir, 'C--x', 'sess.jsonl');
    writeFileSync(main, line('a', 10) + line('a', 10) + '{"type":"user"}\n');
    writeFileSync(path.join(dir, 'C--x', 'sess', 'subagents', 'agent-1.jsonl'), line('b', 5));
    const scanner = new UsageScanner(dir);
    expect((await scanner.scan()).map((e) => e.key).sort()).toEqual(['a:r-a', 'a:r-a', 'b:r-b']);

    const half = line('c', 7);
    writeFileSync(main, readFileSync(main, 'utf8') + half.slice(0, 20));
    expect(await scanner.scan()).toHaveLength(3);
    writeFileSync(main, readFileSync(main, 'utf8') + half.slice(20));
    const all = await scanner.scan();
    expect(all).toHaveLength(4);
    expect(all.find((e) => e.key === 'c:r-c')).toMatchObject({ output: 7, project: 'cockpit' });
  });

  it('skips transcripts nobody touched for over a week', async () => {
    const dir = tmp('usage-old');
    mkdirSync(path.join(dir, 'p'));
    const f = path.join(dir, 'p', 'old.jsonl');
    writeFileSync(f, line('z', 1));
    const old = new Date(Date.now() - 10 * 24 * 3600_000);
    utimesSync(f, old, old);
    expect(await new UsageScanner(dir).scan()).toEqual([]);
  });
});

describe('store', () => {
  const stores: Store[] = [];
  afterAll(() => stores.forEach((s) => s.close()));

  it('shows a written status file on the board in under a second', async () => {
    const data = tmp('store');
    const store = new Store(nodeFs, data);
    stores.push(store);
    await store.load();
    store.watch();
    const t0 = performance.now();
    const seen = new Promise<number>((resolve) => {
      store.on(() => {
        if (store.view(new Set()).cards.length > 0) resolve(performance.now() - t0);
      });
    });
    await runHook(ev('SessionStart'), { COCKPIT_DATA: data });
    const ms = await seen;
    if (!process.env.MARROW_CHECK) expect(ms).toBeLessThan(1000);
    expect(store.view(new Set()).cards[0]).toMatchObject({ item: null, lane: 'idle' });
  });

  it('takes over items.json edited outside Cockpit while it runs', async () => {
    const data = tmp('reg');
    const repo = tmp('reg-repo');
    const store = new Store(nodeFs, data);
    stores.push(store);
    await store.load();
    await store.intake({ text: 'AB-1 One', repo, branch: 'main', base: 'main' });
    await store.intake({ text: 'AB-2 Two', repo, branch: 'other', base: 'main' });
    await store.cancel(refIdOf(repo, 'AB-2'));
    store.watch();
    const changed = new Promise<void>((resolve) => store.on((e) => e.kind === 'changed' && resolve()));
    // By hand: AB-2 back on the board, AB-1 gone from the registry.
    const reg = JSON.parse(readFileSync(path.join(data, 'items.json'), 'utf8'));
    reg.items = reg.items.filter((i: { key: string }) => i.key !== 'AB-1').map((i: object) => ({ ...i, archivedAt: null }));
    writeFileSync(path.join(data, 'items.json'), JSON.stringify(reg));
    await changed;
    await new Promise((r) => setTimeout(r, 100));
    expect(store.view(new Set()).items.map((i) => i.key)).toEqual(['AB-2']);
    // Our next write keeps the hand edit instead of the old list.
    await store.cancel(refIdOf(repo, 'AB-2'));
    const after = JSON.parse(readFileSync(path.join(data, 'items.json'), 'utf8'));
    expect(after.items.map((i: { key: string }) => i.key)).toEqual(['AB-2']);
  });

  it('tells when a work item’s session ends, archives an ad-hoc session when it ends', async () => {
    const data = tmp('steps');
    const repo = tmp('steps-repo');
    const store = new Store(nodeFs, data);
    stores.push(store);
    await store.load();
    await store.intake({ text: 'AB-5 Thing', repo, branch: 'main', base: 'main' });
    store.watch();
    const ended: string[] = [];
    store.on((e) => e.kind === 'step-ended' && ended.push(e.session));
    const step = (id: string, event: string, env: Record<string, string> = {}) =>
      runHook(JSON.stringify({ session_id: id, hook_event_name: event, cwd: repo }), { COCKPIT_DATA: data, ...env });

    await step('item-step', 'SessionStart', { COCKPIT_TICKET: 'AB-5', COCKPIT_PHASE: 'spec' });
    await step('adhoc', 'SessionStart');
    await new Promise((r) => setTimeout(r, 400));
    // ATT-1: one card per session, each in its own lane; the item's session carries its key.
    expect(store.view(new Set()).cards.map((c) => [c.session.id, c.key]).sort()).toEqual([['adhoc', null], ['item-step', 'AB-5']]);
    await step('item-step', 'SessionEnd');
    await step('adhoc', 'SessionEnd');
    await new Promise((r) => setTimeout(r, 600));

    expect(ended).toEqual(['item-step']);
    expect(store.view(new Set()).cards).toEqual([]);
    expect(store.view(new Set()).items.map((i) => i.key)).toEqual(['AB-5']);
    const archive = await store.archiveView();
    expect(archive.adhoc.map((s) => s.id)).toEqual(['adhoc']);
    expect((await store.findSession('adhoc'))?.cwd).toBe(repo); // resumable from its folder
    const detail = await store.detail(refIdOf(repo, 'AB-5'));
    expect(detail?.steps.map((s) => [s.session, s.live])).toEqual([['item-step', false]]);
  });

  it('creates the work item files from pasted Jira text, starting in spec (FLOW-1)', async () => {
    const data = tmp('intake-data');
    const repo = tmp('intake-repo');
    const store = new Store(nodeFs, data, () => new Date(2026, 10, 28, 9, 0));
    await store.load();
    const jira = [
      'SHOP-42: Export orders as CSV',
      '',
      'Description',
      'Customers want to download their orders.',
      '',
      'Acceptance criteria',
      '- A button "Export" on the orders page',
      '- The file has one row per order',
    ].join('\n');
    const r = await store.intake({ text: jira, repo, branch: 'feature/x', base: 'main' });
    expect(r.ok).toBe(true);
    const dir = path.join(repo, '.work', 'SHOP-42');
    const ticket = readFileSync(path.join(dir, 'ticket.md'), 'utf8');
    expect(ticket).toContain('# SHOP-42: Export orders as CSV');
    expect(ticket).toContain('- The file has one row per order');
    const task = readFileSync(path.join(dir, 'task.md'), 'utf8');
    expect(task).toMatch(/key: SHOP-42\ntitle: Export orders as CSV\nphase: spec\n/);
    expect(task).not.toMatch(/track:/);
    expect(store.view(new Set()).items[0].next).toMatchObject({ kind: 'skill', command: '/spec SHOP-42' });
    expect(task).toContain(`repo: ${repo}`);
    expect(store.view(new Set()).items.map((c) => c.key)).toEqual(['SHOP-42']);

    const second = ['ABC-7', 'Title on its own line', 'AC:', '1. first', '2. second'].join('\n');
    await store.intake({ text: second, repo, branch: 'main', base: 'main' });
    expect(readFileSync(path.join(repo, '.work', 'ABC-7', 'ticket.md'), 'utf8')).toMatch(/# ABC-7: Title on its own line[\s\S]*- first\n- second/);
    expect((await store.intake({ text: second, repo, branch: 'main', base: 'main' })).ok).toBe(false);
  });

  it('an item without ticket text offers no /spec until ticket.md has text (TICK-1, TICK-2)', async () => {
    const data = tmp('ticket-data');
    const repo = tmp('ticket-repo');
    const store = new Store(nodeFs, data, () => new Date(2026, 10, 29, 9, 0));
    await store.load();
    await store.intake({ text: '', title: 'Fix login', repo, branch: 'main', base: 'main' });
    const item = () => store.view(new Set()).items[0];
    expect(item()).toMatchObject({ hasTicket: false, next: { kind: 'ticket', label: 'No ticket yet' } });
    const ticket = path.join(repo, '.work', item().key, 'ticket.md');
    writeFileSync(ticket, '  \n');
    const again = new Store(nodeFs, data);
    await again.load();
    expect(again.view(new Set()).items[0].next).toMatchObject({ kind: 'ticket' });
    writeFileSync(ticket, 'Login fails after a password reset.\n');
    const third = new Store(nodeFs, data);
    await third.load();
    expect(third.view(new Set()).items[0]).toMatchObject({ hasTicket: true, next: { kind: 'skill' } });
    store.close();
  });

  it('keeps a log line a skill just wrote to task.md when I ok the spec right after', async () => {
    const data = tmp('skilllog-data');
    const repo = tmp('skilllog-repo');
    const store = new Store(nodeFs, data, () => new Date(2026, 10, 28, 9, 0));
    await store.load();
    await store.intake({ text: 'SHOP-9: Refunds', repo, branch: 'main', base: 'main' });
    const file = path.join(repo, '.work', 'SHOP-9', 'task.md');
    // A skill appends its line; the watcher hasn't told the store yet.
    writeFileSync(file, readFileSync(file, 'utf8').trimEnd() + '\n- 2026-11-28 09:00 · spec · draft written · waiting for my ok\n');
    expect(await store.phaseDone(refIdOf(repo, 'SHOP-9'))).toBe(true);
    const task = readFileSync(file, 'utf8');
    expect(task).toContain('spec · draft written · waiting for my ok');
    expect(task).toMatch(/phase: work/);
    expect(task.indexOf('draft written')).toBeLessThan(task.indexOf('spec · approved → work'));
    store.close();
  });

  it('spec ok moves to work with a plain prompt, done needs nothing but the spec, old phases load as work (FLOW-2..4)', async () => {
    const data = tmp('flow-data');
    const repo = tmp('flow-repo');
    const store = new Store(nodeFs, data, () => new Date(2026, 10, 28, 9, 0));
    await store.load();
    await store.intake({ text: 'SHOP-10: Export', repo, branch: 'main', base: 'main' });
    const id = refIdOf(repo, 'SHOP-10');
    const dir = path.join(repo, '.work', 'SHOP-10');
    writeFileSync(path.join(dir, 'spec.md'), '- **EXP-1** Downloads a CSV. Done when: one row per order.\n');
    const item = () => store.view(new Set()).items.find((i) => i.id === id)!;
    expect(item()).toMatchObject({ phase: 'spec', phases: ['spec', 'work'] });

    expect(await store.phaseDone(id)).toBe(true);
    expect(item().phase).toBe('work');
    expect(item().next).toEqual({ kind: 'prompt', phase: 'work', command: 'Work on SHOP-10: build it from .work/SHOP-10/spec.md.', label: 'work: up to the agent' });
    expect(readFileSync(path.join(dir, 'task.md'), 'utf8')).toMatch(/phase: work[\s\S]*· spec · approved → work/);

    // Nothing but spec.md (and the ticket and task.md) in the folder: done still works.
    expect(await store.phaseDone(id)).toBe(true);
    expect(item()).toMatchObject({ phase: 'done', canArchive: true });

    // Items written under the old workflow.
    for (const [key, phase] of [['OLD-1', 'testplan'], ['OLD-2', 'spec'], ['OLD-3', 'done'], ['OLD-4', 'reproduce']]) {
      mkdirSync(path.join(repo, '.work', key), { recursive: true });
      writeFileSync(path.join(repo, '.work', key, 'task.md'), `---\nkey: ${key}\ntitle: Old\ntrack: bug\nphase: ${phase}\nbranch: b-${key}\n---\n`);
      await store.addExisting(repo, key, 'Old');
    }
    const phases = Object.fromEntries(store.view(new Set()).items.map((i) => [i.key, i.phase]));
    expect(phases).toMatchObject({ 'OLD-1': 'work', 'OLD-2': 'spec', 'OLD-3': 'done', 'OLD-4': 'work' });
    store.close();
  });

  it('puts an idle session in In review while its item has a doc I have not read (VIEW-3)', async () => {
    const data = tmp('review-data');
    const repo = tmp('review-repo');
    const store = new Store(nodeFs, data);
    stores.push(store);
    await store.load();
    await store.intake({ text: 'REV-1 Thing', repo, branch: 'main', base: 'main' });
    store.watch();
    await runHook(JSON.stringify({ session_id: 'rev', hook_event_name: 'SessionStart', cwd: repo }), { COCKPIT_DATA: data, COCKPIT_TICKET: 'REV-1', COCKPIT_PHASE: 'work' });
    await new Promise((r) => setTimeout(r, 400));
    const lane = () => store.view(new Set()).cards.find((c) => c.session.id === 'rev')?.lane;
    expect(lane()).toBe('idle');
    store.setUnread(refIdOf(repo, 'REV-1'), true);
    expect(lane()).toBe('in-review');
    store.setUnread(refIdOf(repo, 'REV-1'), false);
    expect(lane()).toBe('idle');
  });

  it('cockpit-cli logs to task.md and checks only the spec (DROP-1)', async () => {
    const repo = tmp('cli-repo');
    const dir = path.join(repo, '.work', 'K-1');
    mkdirSync(path.join(dir), { recursive: true });
    writeFileSync(path.join(dir, 'task.md'), '---\nkey: K-1\nphase: spec\n---\n\n# Log\n\n- 2026-11-28 08:00 · intake\n');
    const now = () => new Date(2026, 10, 28, 9, 5);
    const sub = path.join(repo, 'src');
    mkdirSync(sub);
    expect(await runCli(['log', 'K-1', 'spec', '·', 'draft written · waiting for my ok'], sub, now)).toEqual({ code: 0, out: 'logged: 2026-11-28 09:05 · spec · draft written · waiting for my ok' });
    expect(readFileSync(path.join(dir, 'task.md'), 'utf8')).toMatch(/- 2026-11-28 08:00 · intake\n- 2026-11-28 09:05 · spec · draft written · waiting for my ok\n/);

    writeFileSync(path.join(dir, 'handoff.md'), '# Handoff\n## Next\n1. x\n');
    expect(await runCli(['check', 'K-1', 'handoff'], repo)).toMatchObject({ code: 2, out: expect.stringMatching(/only the spec/) });
    expect(await runCli(['archgate-pre', 'K-1'], repo)).toMatchObject({ code: 2 });
    const help = (await runCli(['help'], repo)).out;
    expect(help).toMatch(/context <KEY>[\s\S]*log <KEY>[\s\S]*check <KEY> spec/);
    expect(help).not.toMatch(/archgate|testplan|arch-gate/);
    expect((await runCli(['check', 'K-1', 'spec'], repo)).out).toBe('problems · no spec.md');
    expect((await runCli(['check', 'K-9', 'spec'], repo)).code).toBe(2);
  });

  it('creates a work item from a plain prompt or from nothing, with a key made from the repo name', async () => {
    const data = tmp('free-data');
    const repo = path.join(tmp('free'), 'gym app');
    const store = new Store(nodeFs, data, () => new Date(2026, 10, 28, 9, 0));
    await store.load();
    const a = await store.intake({ text: 'Add a rest timer between sets.\nIt should beep. See GYM-1 for context.', repo, branch: 'main', base: 'main' });
    expect(a).toMatchObject({ ok: true, key: 'GYMAPP-1' });
    const dir = path.join(repo, '.work', 'GYMAPP-1');
    expect(readFileSync(path.join(dir, 'ticket.md'), 'utf8')).toContain('It should beep.');
    expect(readFileSync(path.join(dir, 'task.md'), 'utf8')).toContain('title: Add a rest timer between sets.');

    const b = await store.intake({ text: '', title: 'Clean up', repo, branch: 'main', base: 'main' });
    expect(b, JSON.stringify(b)).toMatchObject({ ok: true, key: 'GYMAPP-2' });
    expect(existsSync(path.join(repo, '.work', 'GYMAPP-2', 'ticket.md'))).toBe(false);
    expect(store.view(new Set()).items.map((c) => c.title).sort()).toEqual(['Add a rest timer between sets.', 'Clean up']);
    // Parallel is fine: nothing waits, nothing is parked.
    expect(readFileSync(path.join(repo, '.work', 'GYMAPP-2', 'task.md'), 'utf8')).not.toContain('state:');
  });

  it('runs work items in parallel; a new session joins a folder’s item only when it is the only open one', async () => {
    const data = tmp('par-data');
    const repo = tmp('par-repo');
    const store = new Store(nodeFs, data, () => new Date(2026, 10, 28, 9, 0));
    await store.load();
    const a = await store.intake({ text: 'PAR-1 First', repo, branch: 'main', base: 'main' });
    if (!a.ok) throw new Error('intake failed');
    expect(store.itemIn(repo + path.sep)).toBe(a.item);
    const b = await store.intake({ text: 'PAR-2 Second', repo, branch: 'main', base: 'main' });
    if (!b.ok) throw new Error('intake failed');
    expect(store.itemIn(repo)).toBeNull();
    const view = () => Object.fromEntries(store.view(new Set()).items.map((i) => [i.key, i.sharesWith]));
    expect(view()).toEqual({ 'PAR-1': ['PAR-2'], 'PAR-2': ['PAR-1'] });

    // Its own worktree: no longer sharing, and sessions there belong to it.
    const wt = `${repo}-par-2`;
    await store.setWorktree(b.item, wt, 'PAR-2');
    expect(view()).toEqual({ 'PAR-1': [], 'PAR-2': [] });
    expect(store.itemIn(path.join(wt, 'src'))).toBe(b.item);
    expect(store.itemIn(repo)).toBe(a.item);
    expect(store.itemOfSession({ id: 'x', ticket: null, cwd: wt })).toBe(b.item);
    expect(store.itemOfSession({ id: 'y', ticket: null, cwd: repo, firstPrompt: '/spec PAR-1' })).toBe(a.item);
    expect(store.itemOfSession({ id: 'z', ticket: null, cwd: repo, firstPrompt: 'tidy up' })).toBeNull();
    expect(readFileSync(path.join(repo, '.work', 'PAR-2', 'task.md'), 'utf8')).toMatch(/worktree: .*par-2[\s\S]*own worktree/);
  });

  it('finds .work folders it did not make, harmonizes them, and leaves archived ones archived', async () => {
    const data = tmp('disc-data');
    const root = tmp('disc-root');
    const repo = path.join(root, 'shop');
    const w = (key: string, file: string, text: string) => {
      mkdirSync(path.join(repo, '.work', key), { recursive: true });
      writeFileSync(path.join(repo, '.work', key, file), text);
    };
    // Made by an agent in a terminal: no task.md at all.
    w('SHOP-7', 'spec.md', '# Spec: Status at a glance (SHOP-7)\n');
    // From another machine, under the old workflow.
    w('SHOP-1', 'task.md', '---\nkey: SHOP-1\ntitle: i pasted this prompt and it got cut o\ntrack: feature\nphase: debrief\nrepo: D:\\work\\shop\nstate: backlog\n---\n\n# Gate log\n\n- 2026-11-01 · intake\n');
    w('SHOP-1', 'spec.md', '# Spec: Export orders (SHOP-1)\n');
    w('SHOP-2', 'task.md', '---\nkey: SHOP-2\ntitle: Old one\nphase: done\n---\n');
    mkdirSync(path.join(repo, '.work', 'evidence-only'), { recursive: true });
    writeFileSync(path.join(data, 'items.json'), JSON.stringify({ items: [{ key: 'SHOP-2', repo, title: 'Old one', archivedAt: '2026-11-02T00:00:00Z' }] }));

    const store = new Store(nodeFs, data, () => new Date(2026, 10, 29, 8, 0));
    stores.push(store);
    await store.load();
    store.watch();
    expect((await store.discover([root, repo])).sort()).toEqual(['SHOP-1', 'SHOP-7']);
    const items = Object.fromEntries(store.view(new Set()).items.map((i) => [i.key, { title: i.title, phase: i.phase }]));
    expect(items).toEqual({ 'SHOP-1': { title: 'Export orders', phase: 'work' }, 'SHOP-7': { title: 'Status at a glance', phase: 'spec' } });
    const one = readFileSync(path.join(repo, '.work', 'SHOP-1', 'task.md'), 'utf8');
    expect(one).toMatch(/^---\nkey: SHOP-1\ntitle: Export orders\nphase: work\nrepo: .*shop\n---\n\n# Log\n\n- 2026-11-01 · intake\n- 2026-11-29 08:00 · harmonized · title from the docs, phase debrief → work, track, state dropped\n$/);
    expect(existsSync(path.join(repo, '.work', 'SHOP-7', 'task.md'))).toBe(true);
    // Again: nothing new, nothing rewritten.
    expect(await store.discover([repo])).toEqual([]);
    expect(readFileSync(path.join(repo, '.work', 'SHOP-1', 'task.md'), 'utf8')).toBe(one);

    // A folder an agent makes while Marrow runs shows up by itself.
    w('SHOP-8', 'ticket.md', '# SHOP-8: Fix login\n');
    await expect.poll(() => store.view(new Set()).items.map((i) => i.key).sort(), { timeout: 5000 }).toEqual(['SHOP-1', 'SHOP-7', 'SHOP-8']);
  });

  it('keeps archived items with work left in sight as parked, until restored or marked done', async () => {
    const data = tmp('park-data');
    const repo = tmp('park-repo');
    const w = (key: string, phase: string) => {
      mkdirSync(path.join(repo, '.work', key), { recursive: true });
      writeFileSync(path.join(repo, '.work', key, 'task.md'), `---\nkey: ${key}\ntitle: ${key} title\nphase: ${phase}\n---\n\n# Log\n`);
    };
    // Archived before the registry kept the step: read once from task.md.
    w('OLD-1', 'build');
    w('OLD-2', 'done');
    writeFileSync(path.join(data, 'items.json'), JSON.stringify({ items: [
      { key: 'OLD-1', repo, title: 'OLD-1 title', archivedAt: '2026-11-01T00:00:00Z' },
      { key: 'OLD-2', repo, title: 'OLD-2 title', archivedAt: '2026-11-02T00:00:00Z' },
    ] }));
    const store = new Store(nodeFs, data, () => new Date(2026, 10, 29, 8, 0));
    stores.push(store);
    await store.load();
    expect(store.view(new Set()).parked.map((p) => [p.key, p.phase])).toEqual([['OLD-1', 'work']]);
    const reg = JSON.parse(readFileSync(path.join(data, 'items.json'), 'utf8'));
    expect(reg.items.map((i: { key: string; phase: string }) => [i.key, i.phase])).toEqual([['OLD-1', 'work'], ['OLD-2', 'done']]);

    // Cancelled in spec: parked. Archived once done: not.
    await store.intake({ text: 'NEW-1 Not started', repo, branch: 'main', base: 'main' });
    await store.intake({ text: 'NEW-2 Finished', repo, branch: 'main', base: 'main' });
    const id = (k: string) => refIdOf(repo, k);
    await store.cancel(id('NEW-1'));
    await store.phaseDone(id('NEW-2'));
    await store.phaseDone(id('NEW-2'));
    await store.archive(id('NEW-2'));
    expect(store.view(new Set()).parked.map((p) => [p.key, p.phase]).sort()).toEqual([['NEW-1', 'spec'], ['OLD-1', 'work']]);

    // Done while parked: task.md says so, it stays archived and leaves the parked list.
    expect(await store.parkedDone(id('OLD-1'))).toBe(true);
    expect(readFileSync(path.join(repo, '.work', 'OLD-1', 'task.md'), 'utf8')).toMatch(/phase: done[\s\S]*2026-11-29 08:00 · work · done · while parked/);
    expect(store.view(new Set()).items.map((i) => i.key)).toEqual([]);
    // Restored: back on the board where it stopped.
    await store.restore(id('NEW-1'));
    const v = store.view(new Set());
    expect(v.parked).toEqual([]);
    expect(v.items.map((i) => [i.key, i.phase])).toEqual([['NEW-1', 'spec']]);
  });

  it('ignores a workflow.yaml left in the data folder and writes none (DROP-1)', async () => {
    const data = tmp('wf');
    writeFileSync(path.join(data, 'workflow.yaml'), 'tracks:\n  solo:\n    phases:\n      - { id: one }\n');
    const store = new Store(nodeFs, data);
    stores.push(store);
    await store.load();
    expect(Object.keys(store.view(new Set())).sort()).toEqual(['cards', 'items', 'needsMe', 'parked']);
    const fresh = tmp('wf-fresh');
    await new Store(nodeFs, fresh).load();
    expect(existsSync(path.join(fresh, 'workflow.yaml'))).toBe(false);
  });
});

describe('cost grows with what is active', () => {
  /** Fake disk that counts what the store reads and watches. */
  function fakeFs(files: Map<string, string>) {
    const reads: string[] = [];
    const watched: string[] = [];
    const norm = (p: string) => p.replace(/\\/g, '/');
    const fs: FsAdapter = {
      async readFile(p) {
        reads.push(norm(p));
        return files.get(norm(p)) ?? null;
      },
      async readdir(p) {
        reads.push(norm(p) + '/');
        const prefix = norm(p) + '/';
        const names = new Set<string>();
        for (const k of files.keys()) if (k.startsWith(prefix)) names.add(k.slice(prefix.length).split('/')[0]);
        return [...names];
      },
      async writeFile(p, d) {
        files.set(norm(p), d);
      },
      async remove(p) {
        files.delete(norm(p));
      },
      async mkdir() {},
      watch(p) {
        watched.push(norm(p));
        return () => {};
      },
    };
    return { fs, reads, watched };
  }

  function world(active: number, archived: number, closed: number) {
    const files = new Map<string, string>();
    const items = [];
    for (let i = 0; i < active + archived; i++) {
      const key = `K-${i}`;
      const repo = `C:/repos/r${i % 7}`;
      items.push({ key, repo, title: key, archivedAt: i < active ? null : '2026-01-01T00:00:00Z', ...(i < active ? {} : { phase: i % 2 ? 'done' : 'work' }) });
      files.set(`${repo}/.work/${key}/task.md`, `---\nkey: ${key}\ntrack: feature\nphase: spec\n---\n`);
      files.set(`${repo}/.work/${key}/spec.md`, '# spec');
    }
    files.set('D:/data/items.json', JSON.stringify({ items }));
    for (let i = 0; i < closed; i++) files.set(`D:/data/sessions/closed/c${i}.json`, JSON.stringify({ id: `c${i}`, status: 'ended' }));
    files.set('D:/data/sessions/live1.json', JSON.stringify({ id: 'live1', status: 'working', cwd: 'C:/x', ticket: null, updatedAt: '', startedAt: '' }));
    return files;
  }

  it('reads and watches only active work items and live sessions, however big the archive is', async () => {
    const small = fakeFs(world(20, 500, 2000));
    const s1 = new Store(small.fs, 'D:/data');
    await s1.load();
    s1.watch();
    const big = fakeFs(world(20, 5000, 2000));
    const s2 = new Store(big.fs, 'D:/data');
    await s2.load();
    s2.watch();

    expect(small.reads.length).toBe(big.reads.length);
    expect(small.reads.some((r) => r.includes('/closed'))).toBe(false);
    expect(small.reads.some((r) => /K-(2\d|[3-9]\d|\d{3,})\//.test(r))).toBe(false); // nothing archived
    const itemWatches = small.watched.filter((w) => w.includes('/.work/'));
    expect(itemWatches).toHaveLength(20);
    expect(s1.view(new Set()).items).toHaveLength(20);
    expect(s1.view(new Set()).parked).toHaveLength(250); // the archived ones with work left, from items.json alone
    expect(s1.view(new Set()).cards).toHaveLength(1); // the one live session
  });
});

describe('live diff', () => {
  const git = (cwd: string, ...args: string[]) =>
    new Promise<void>((res, rej) => execFile('git', args, { cwd }, (e) => (e ? rej(e) : res())));

  it('shows branch against base, including uncommitted and new files, and changes when a file does', async () => {
    const repo = tmp('git');
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'config', 'user.email', 'test@example.invalid');
    await git(repo, 'config', 'user.name', 'test');
    writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\nthree\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'base');
    await git(repo, 'checkout', '-q', '-b', 'feature');
    writeFileSync(path.join(repo, 'a.txt'), 'one\nTWO\nthree\n');
    await git(repo, 'commit', '-q', '-am', 'change');
    writeFileSync(path.join(repo, 'b.txt'), 'new\n');

    let d = await repoDiff(repo, 'main');
    const a = d.files.find((f) => f.path === 'a.txt')!;
    expect(a.lines.filter((l) => l.kind !== 'ctx' && l.kind !== 'hunk').map((l) => [l.kind, l.text, l.oldNo ?? l.newNo])).toEqual([
      ['del', 'two', 2],
      ['add', 'TWO', 2],
    ]);
    expect(d.files.find((f) => f.path === 'b.txt')).toMatchObject({ status: 'untracked' });
    expect(d.ahead).toBe(1);

    writeFileSync(path.join(repo, 'a.txt'), 'one\nTWO\nthree\nfour\n');
    d = await repoDiff(repo, 'main');
    expect(d.files.find((f) => f.path === 'a.txt')!.lines.some((l) => l.kind === 'add' && l.text === 'four' && l.newNo === 4)).toBe(true);
  });

  it('gives a work item its own worktree: same .work, own branch, nothing of .work committable', async () => {
    const repo = tmp('wt');
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'config', 'user.email', 'test@example.invalid');
    await git(repo, 'config', 'user.name', 'test');
    writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'base');
    mkdirSync(path.join(repo, '.work', 'K-2'), { recursive: true });
    writeFileSync(path.join(repo, '.work', 'K-2', 'spec.md'), '# Spec: two\n');
    const folder = `${repo}-k-2`;
    expect(await addWorktree(repo, folder, 'K-2')).toEqual({ ok: true });
    expect(readFileSync(path.join(folder, '.work', 'K-2', 'spec.md'), 'utf8')).toBe('# Spec: two\n');
    expect((await worktrees(repo)).map((w) => realpathSync.native(w).toLowerCase())).toEqual([realpathSync.native(folder).toLowerCase()]);
    writeFileSync(path.join(folder, 'b.txt'), 'new\n');
    expect((await pendingChanges(folder)).files).toEqual(['b.txt']);
    expect((await commitAll(folder, 'b')).ok).toBe(true);
    // The repo itself is untouched: the change lives on K-2 only.
    expect(existsSync(path.join(repo, 'b.txt'))).toBe(false);
    expect((await pendingChanges(repo)).files).toEqual([]);
  });

  it('shows only what the branch changed since it left the base, even when the local base is stale and origin moved on', async () => {
    const repo = tmp('git-fork');
    await git(repo, 'init', '-q', '-b', 'release');
    await git(repo, 'config', 'user.email', 'test@example.invalid');
    await git(repo, 'config', 'user.name', 'test');
    writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'release branch made');
    // Another ticket lands on origin/release; the local release stays behind.
    await git(repo, 'checkout', '-q', '-b', 'tmp');
    writeFileSync(path.join(repo, 'other.txt'), 'other ticket\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'other ticket');
    await git(repo, 'update-ref', 'refs/remotes/origin/release', 'HEAD');
    // My branch starts there.
    await git(repo, 'checkout', '-q', '-b', 'mine');
    writeFileSync(path.join(repo, 'a.txt'), 'one\nmine\n');
    await git(repo, 'commit', '-q', '-am', 'my change');
    // origin/release moves on after that.
    await git(repo, 'checkout', '-q', 'tmp');
    writeFileSync(path.join(repo, 'later.txt'), 'someone else, later\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'later');
    await git(repo, 'update-ref', 'refs/remotes/origin/release', 'HEAD');
    await git(repo, 'checkout', '-q', 'mine');

    const d = await repoDiff(repo, 'release');
    expect(d.files.map((f) => f.path)).toEqual(['a.txt']);
    expect(d.from).toBe('origin/release');
    expect(d.ahead).toBe(1);
    // Without a remote copy it is the local base, as before.
    await git(repo, 'update-ref', '-d', 'refs/remotes/origin/release');
    expect((await repoDiff(repo, 'release')).files.map((f) => f.path).sort()).toEqual(['a.txt', 'other.txt']);
  });

  it('finds the release the branch came from on its own, whatever task.md says', async () => {
    const repo = tmp('git-detect');
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'config', 'user.email', 'test@example.invalid');
    await git(repo, 'config', 'user.name', 'test');
    writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'start');
    await git(repo, 'branch', 'release/1');
    await git(repo, 'checkout', '-q', '-b', 'release/2');
    writeFileSync(path.join(repo, 'r2.txt'), 'release 2 work\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'release 2');
    await git(repo, 'update-ref', 'refs/remotes/origin/release/2', 'HEAD');
    await git(repo, 'checkout', '-q', '-b', 'SHOP-1');
    writeFileSync(path.join(repo, 'a.txt'), 'one\nmine\n');
    await git(repo, 'commit', '-q', '-am', 'my change');
    // A colleague's branch cut from mine is no base.
    await git(repo, 'checkout', '-q', '-b', 'SHOP-2');
    writeFileSync(path.join(repo, 'b.txt'), 'theirs\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'theirs');
    await git(repo, 'checkout', '-q', 'SHOP-1');

    const d = await repoDiff(repo, 'main');
    expect(d.files.map((f) => f.path)).toEqual(['a.txt']);
    expect(['release/2', 'origin/release/2']).toContain(d.from);
    expect(d.ahead).toBe(1);
  });

  it('on the base branch itself it is only what is not committed yet', async () => {
    const repo = tmp('git-main');
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'config', 'user.email', 'test@example.invalid');
    await git(repo, 'config', 'user.name', 'test');
    writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'base');
    writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n');
    await git(repo, 'commit', '-q', '-am', 'committed on main');
    writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\nthree\n');
    const d = await repoDiff(repo, 'main');
    expect(d.ahead).toBe(0);
    expect(d.files.find((f) => f.path === 'a.txt')!.lines.filter((l) => l.kind === 'add').map((l) => l.text)).toEqual(['three']);
  });

  it('proposes what is not committed yet, new files too, never .work/; and commits exactly that', async () => {
    const repo = tmp('git-commit');
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'config', 'user.email', 'test@example.invalid');
    await git(repo, 'config', 'user.name', 'test');
    writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'base');
    writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n');
    mkdirSync(path.join(repo, 'src'));
    writeFileSync(path.join(repo, 'src', 'b.txt'), 'new\n');
    // .work/ not ignored here on purpose: Cockpit's own files still stay out.
    mkdirSync(path.join(repo, '.work', 'K-1'), { recursive: true });
    writeFileSync(path.join(repo, '.work', 'K-1', 'task.md'), 'x\n');

    const p = await pendingChanges(repo);
    expect(p.files.sort()).toEqual(['a.txt', 'src/b.txt']);
    expect(p.diff).toContain('+two');

    expect(await commitAll(repo, '  ')).toMatchObject({ ok: false });
    const r = await commitAll(repo, 'Add two\n\nAnd a new file.');
    expect(r.ok).toBe(true);
    expect(r.hash).toMatch(/^[0-9a-f]{7,}$/);
    expect((await pendingChanges(repo)).files).toEqual([]);
    const log = await new Promise<string>((res) => execFile('git', ['log', '-1', '--format=%B', '--name-only'], { cwd: repo }, (_e, out) => res(String(out))));
    expect(log).toContain('Add two\n\nAnd a new file.');
    expect(log).toContain('src/b.txt');
    expect(log).not.toContain('.work');
  });

  it('SEC-1: the secret scan sees every pending change, whatever git config or file kind hides it', async () => {
    const repo = tmp('git-scan');
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'config', 'user.email', 'test@example.invalid');
    await git(repo, 'config', 'user.name', 'test');
    const pw = ['Tr0ub4', 'dor&3x'].join('');
    const line = `const password = "${pw}";\n`;
    const found = async () => scanFiles((await pendingChanges(repo)).scan).map((x) => `${x.file}:${x.line}`).sort();
    // No commit yet: there is no diff to read.
    writeFileSync(path.join(repo, 'first.ts'), line);
    expect(await found()).toEqual(['first.ts:1']);
    await git(repo, 'add', 'first.ts');
    expect(await found()).toEqual(['first.ts:1']);
    for (const f of ['a.ts', 'gone.ts', 'hidden.ts', 'ä b.ts']) writeFileSync(path.join(repo, f), 'one\n');
    writeFileSync(path.join(repo, '.gitattributes'), 'hidden.ts -diff\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'base');
    await git(repo, 'config', 'diff.noprefix', 'true');
    await git(repo, 'config', 'diff.mnemonicPrefix', 'true');

    writeFileSync(path.join(repo, 'a.ts'), `one\ntwo\n${line}`);
    writeFileSync(path.join(repo, 'ä b.ts'), `one\r\n${line}`);
    writeFileSync(path.join(repo, 'hidden.ts'), `one\n${line}`);
    writeFileSync(path.join(repo, 'utf16.txt'), Buffer.from(`\ufeff${line}`, 'utf16le'));
    mkdirSync(path.join(repo, 'new'));
    writeFileSync(path.join(repo, 'new', 'x.ts'), line);
    writeFileSync(path.join(repo, 'new', '.env'), 'A=1\n');
    writeFileSync(path.join(repo, 'bin.dat'), Buffer.from([0, 1, 2]));
    rmSync(path.join(repo, 'gone.ts'));
    const all = ['a.ts:3', 'hidden.ts:2', 'new/.env:null', 'new/x.ts:1', 'utf16.txt:1', 'ä b.ts:2'].sort();
    expect(await found()).toEqual(all);
    // Staged first, then taken out of the working tree's diff: still new.
    await git(repo, 'rm', '-q', '--cached', 'a.ts');
    expect(await found()).toEqual([...all.filter((x) => x !== 'a.ts:3'), 'a.ts:3'].sort());
  }, 30_000);

  it('SEC-1: a commit is refused before anything is staged, and again when a file changed after the look', async () => {
    const repo = tmp('git-refuse');
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'config', 'user.email', 'test@example.invalid');
    await git(repo, 'config', 'user.name', 'test');
    writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'base');
    writeFileSync(path.join(repo, 'a.txt'), 'two\n');
    const status = () => new Promise<string>((res) => execFile('git', ['status', '--porcelain'], { cwd: repo }, (_e, out) => res(String(out))));
    expect(await commitAll(repo, 'm', () => 'no')).toEqual({ ok: false, error: 'no' });
    expect(await status()).toBe(' M a.txt\n');
    const seen: string[] = [];
    const late = await commitAll(repo, 'm', (scan, staged) => {
      if (!staged) writeFileSync(path.join(repo, 'a.txt'), 'three\n');
      seen.push(`${staged}:${scan.map((f) => f.lines.map((l) => l.text).join('|')).join()}`);
      return staged ? 'changed' : null;
    });
    expect(late).toEqual({ ok: false, error: 'changed' });
    expect(seen).toEqual(['false:two', 'true:three']);
    expect((await commitAll(repo, 'm', () => null)).ok).toBe(true);
  }, 30_000);

  it('commits when .gitignore already ignores .work/ (the usual setup), deleted files too', async () => {
    const repo = tmp('git-commit-ignored');
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'config', 'user.email', 'test@example.invalid');
    await git(repo, 'config', 'user.name', 'test');
    writeFileSync(path.join(repo, '.gitignore'), '.work/\n');
    writeFileSync(path.join(repo, 'old.txt'), 'old\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'base');
    mkdirSync(path.join(repo, '.work', 'K-1'), { recursive: true });
    writeFileSync(path.join(repo, '.work', 'K-1', 'task.md'), 'x\n');
    writeFileSync(path.join(repo, 'new.txt'), 'new\n');
    rmSync(path.join(repo, 'old.txt'));
    expect((await pendingChanges(repo)).files.sort()).toEqual(['new.txt', 'old.txt']);
    const r = await commitAll(repo, 'Replace old with new');
    expect(r).toMatchObject({ ok: true });
    expect((await pendingChanges(repo)).files).toEqual([]);
  });

  it('commits a deletion that is already staged (git rm), alone or with other changes', async () => {
    const repo = tmp('git-commit-staged-rm');
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'config', 'user.email', 'test@example.invalid');
    await git(repo, 'config', 'user.name', 'test');
    writeFileSync(path.join(repo, '.gitignore'), '.work/\n');
    for (const f of ['gone.txt', 'gone2.txt', 'kept.txt']) writeFileSync(path.join(repo, f), `${f}\n`);
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'base');
    mkdirSync(path.join(repo, '.work', 'K-1'), { recursive: true });
    writeFileSync(path.join(repo, '.work', 'K-1', 'task.md'), 'x\n');

    await git(repo, 'rm', '-q', 'gone.txt');
    writeFileSync(path.join(repo, 'kept.txt'), 'changed\n');
    writeFileSync(path.join(repo, 'new.txt'), 'new\n');
    expect((await pendingChanges(repo)).files.sort()).toEqual(['gone.txt', 'kept.txt', 'new.txt']);
    expect(await commitAll(repo, 'Drop gone, change kept')).toMatchObject({ ok: true });
    expect((await pendingChanges(repo)).files).toEqual([]);
    const names = await new Promise<string>((res) => execFile('git', ['show', '--name-status', '--format=', 'HEAD'], { cwd: repo }, (_e, out) => res(String(out))));
    expect(names.trim().split(/\r?\n/).sort()).toEqual(['A\tnew.txt', 'D\tgone.txt', 'M\tkept.txt']);

    // Only a staged deletion: nothing to add, and the commit still holds just that.
    await git(repo, 'rm', '-q', 'gone2.txt');
    expect(await commitAll(repo, 'Drop gone2')).toMatchObject({ ok: true });
    const only = await new Promise<string>((res) => execFile('git', ['show', '--name-status', '--format=', 'HEAD'], { cwd: repo }, (_e, out) => res(String(out))));
    expect(only.trim()).toBe('D\tgone2.txt');
    expect((await pendingChanges(repo)).files).toEqual([]);
  });

  it('explains a base without commits instead of failing', async () => {
    const repo = tmp('git-empty');
    await git(repo, 'init', '-q', '-b', 'main');
    mkdirSync(path.join(repo, 'src'));
    writeFileSync(path.join(repo, 'src', 'x.ts'), 'x\n');
    const d = await repoDiff(repo, 'main');
    expect(d.note).toMatch(/no commit/);
    expect(d.files.map((f) => f.path)).toEqual(['src/x.ts']);
    expect(readdirSync(repo)).toContain('.git');
  });
});
