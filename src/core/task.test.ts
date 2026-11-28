import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendLog, logLine, parseTask, setFront } from './task';

const HAND_KEPT = `---
key: COCKPIT-1
title: Cockpit, an agentic coding terminal with guided workflow
track: feature
phase: testplan
repo: C:\\Projekte\\cockpit
branch: main
base: main
---

# Gate log

- 2026-11-28 · intake · passed · ticket.md written from design conversation
- 2026-11-28 · spec · passed (answer) · my answers:
  1. Tracked as external session.
  2. Only Cockpit writes task.md.

<!-- Until Cockpit exists, Claude maintains this file by hand. -->
`;

describe('task.md', () => {
  it('reads the frontmatter and the log of a hand-kept file', () => {
    const t = parseTask(HAND_KEPT);
    expect(t.front).toMatchObject({ key: 'COCKPIT-1', track: 'feature', phase: 'testplan', repo: 'C:\\Projekte\\cockpit' });
    expect(t.log).toHaveLength(2);
    expect(t.log[1].text).toContain('2. Only Cockpit writes task.md.');
  });

  it('appends to the log and keeps the frontmatter, earlier entries and everything after the log', () => {
    let md = setFront(HAND_KEPT, { phase: 'slice' });
    md = appendLog(md, logLine(new Date(2026, 10, 28, 14, 5), 'testplan · done → slice', 'looks good'));
    expect(parseTask(md).front.phase).toBe('slice');
    expect(md).toBe(
      HAND_KEPT.replace('phase: testplan', 'phase: slice').replace(
        '  2. Only Cockpit writes task.md.\n',
        '  2. Only Cockpit writes task.md.\n- 2026-11-28 14:05 · testplan · done → slice · looks good\n',
      ),
    );
  });

  it('starts a log in a file that has none', () => {
    const md = appendLog('---\nkey: K-1\n---\n', 'first');
    expect(parseTask(md).log.map((l) => l.text)).toEqual(['first']);
  });

  it('keeps Windows line endings', () => {
    const crlf = HAND_KEPT.replace(/\n/g, '\r\n');
    const md = appendLog(setFront(crlf, { phase: 'build' }), 'x');
    expect(md.replace(/\r\n/g, '')).not.toContain('\n');
    expect(parseTask(md).front.phase).toBe('build');
  });

  const real = path.resolve(__dirname, '../../.work/COCKPIT-1/task.md');
  it.skipIf(!existsSync(real))('round-trips this ticket’s own hand-kept task.md', () => {
    const src = readFileSync(real, 'utf8');
    const md = appendLog(src, 'x');
    expect(parseTask(md).log.length).toBe(parseTask(src).log.length + 1);
    expect(md.replace(/- x\r?\n/, '')).toBe(src);
  });
});
