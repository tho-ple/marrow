// `npm run screenshot`: renders docs/screenshot.png from a demo spec, using the e2e harness
// (stub Claude, temp data folder; nothing from your own setup is read).
import { test } from '@playwright/test';
import path from 'node:path';
import { launch, openSpec, ROOT } from '../test/e2e/app';

test('screenshot for the README', async () => {
  const c = await launch({
    items: [
      {
        key: 'SHOP-7',
        repo: 'shop',
        title: 'Show how long a card sits in its lane',
        phase: 'build',
        docs: {
          'ticket.md': '# SHOP-7: Show how long a card sits in its lane\n\nPeople lose track of cards that stall. Show the age on each card.\n',
          'spec.md':
            '# SHOP-7 · Card age\n\n## Requirements\n\n- **AGE-1** Each card shows how long it has been in its lane (`3d`, `5h`).\n  - Done when: a card moved yesterday shows `1d`.\n- **AGE-2** Cards older than the lane limit are marked.\n  - Done when: a card past the limit gets the warning colour.\n\n## Open questions\n\n- Count weekends? → no, calendar time.\n',
          'design.md': '# Design\n\nAge comes from the last `moved` event in the card history; no new storage.\n',
          'tasks.md': '# Tasks\n\n- [x] Age from history (AGE-1)\n- [x] Badge on the card (AGE-1)\n- [ ] Lane limit and warning colour (AGE-2)\n',
        },
      },
      { key: 'SHOP-8', repo: 'shop', title: 'Undo for archived cards', phase: 'spec' },
    ],
  });
  await c.page.setViewportSize({ width: 1440, height: 900 });
  await openSpec(c.page, 'SHOP-7');
  await c.page.waitForTimeout(800);
  // The fixture lives in a temp folder; show a neutral path instead of the machine's own.
  await c.page.evaluate((tmp) => {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue?.includes(tmp)) n.nodeValue = n.nodeValue.split(tmp).join(String.raw`C:\code`);
  }, c.projects);
  await c.page.screenshot({ path: path.join(ROOT, 'docs', 'screenshot.png') });
  await c.close();
});
