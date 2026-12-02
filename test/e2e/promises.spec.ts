import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { launch, openSpec, type Launched } from './app';

let c: Launched;
test.afterEach(async () => c?.close());

test('a big archive does not slow the board: ready in under a second, watching only active items', async () => {
  let t0 = 0;
  c = await launch({
    setup: (data, projects) => {
      const items = [];
      for (let i = 0; i < 520; i++) {
        const key = `K-${i}`;
        const repo = path.join(projects, `r${i % 7}`);
        mkdirSync(path.join(repo, '.work', key), { recursive: true });
        writeFileSync(path.join(repo, '.work', key, 'task.md'), `---\nkey: ${key}\ntitle: Item ${i}\ntrack: feature\nphase: spec\n---\n`);
        items.push({ key, repo, title: `Item ${i}`, archivedAt: i < 20 ? null : '2026-01-01T00:00:00Z' });
      }
      writeFileSync(path.join(data, 'items.json'), JSON.stringify({ items }));
      const closed = path.join(data, 'sessions', 'closed');
      mkdirSync(closed, { recursive: true });
      for (let i = 0; i < 2000; i++) {
        writeFileSync(path.join(closed, `c${i}.json`), JSON.stringify({ id: `c${i}`, status: 'ended', cwd: projects, ticket: `K-${i % 520}`, startedAt: '', updatedAt: '' }));
      }
      t0 = Date.now();
    },
  });
  const { page, app } = c;
  const started = Date.now();
  await expect(page.locator('.node.spec')).toHaveCount(20);
  const boardMs = Date.now() - started;
  console.log(`board ready ${boardMs} ms after the window opened; app start to board: ${Date.now() - t0} ms`);
  expect(boardMs).toBeLessThan(1000);
  // Most of this is Electron starting a process, which swings 1.4–5 s with load on the PC; Marrow's
  // own part is the board check above. This bound only catches a start that hangs.
  expect(Date.now() - t0).toBeLessThan(8000);
  const watched: string[] = await app.evaluate(() => (globalThis as any).__cockpitStore.watched.filter((w: string) => w.includes('.work')));
  // One watch per active item, plus one per repo's .work/ so new folders show up (7 repos).
  expect(watched.filter((w) => /\.work[\\/]K-/.test(w))).toHaveLength(20);
  expect(watched.filter((w) => /\.work$/.test(w))).toHaveLength(7);
});

test('no request leaves the PC: every screen with a recording proxy sees nothing', async () => {
  const seen: string[] = [];
  const server = net.createServer((sock) => {
    sock.once('data', (d) => seen.push(d.toString('latin1').split('\r\n')[0]));
    sock.destroy();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as net.AddressInfo).port;
  try {
    c = await launch({
      env: { COCKPIT_TEST_PROXY: `127.0.0.1:${port}` },
      items: [
        {
          key: 'K-1',
          repo: 'shop',
          phase: 'build',
          docs: {
            'spec.md': '# Spec\n\n[web link](https://example.com)\n\n![remote image](https://example.com/x.png)\n\n```mermaid\ngraph TD; A-->B\n```\n',
          },
        },
      ],
    });
    const { page } = c;
    await openSpec(page, 'K-1');
    await page.click('.ov-strip .doc-link:has-text("spec")');
    await expect(page.locator('.pane-content pre.mermaid svg')).toHaveCount(1);
    await page.locator('[data-art="#changes"]').click();
    await expect(page.locator('.diff-bar, .pane-content .muted').first()).toBeVisible();
    await page.click('#open-spec');
    await page.keyboard.press('Escape');
    await page.click('#new-spec');
    await page.fill('textarea.intake-text','ABC-1 Something\nAcceptance criteria\n- works');
    await page.keyboard.press('Escape');
    // Something that would load from the web, if anything could.
    await page.evaluate(() => {
      const img = new Image();
      img.src = 'https://example.com/probe.png';
      document.body.append(img);
      void fetch('https://example.com/probe.json').catch(() => {});
    });
    await page.waitForTimeout(3000);
    expect(seen).toEqual([]);
    // The page's own attempts are blocked inside Cockpit and logged locally, never sent.
    const log = path.join(c.data, 'blocked-requests.log');
    const blocked = existsSync(log) ? readFileSync(log, 'utf8') : '';
    expect(blocked.split('\n').filter(Boolean).every((l) => l.includes('example.com'))).toBe(true);
  } finally {
    server.close();
  }
});
