import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cockpitMd, doneLabel, moveTo, nextStep, normalizePhase, phaseDone } from './flow';

describe('spec → work → done', () => {
  it('starts a spec with /spec and work with a plain prompt (FLOW-1, FLOW-2)', () => {
    expect(nextStep('spec', 'K-1')).toEqual({ kind: 'skill', phase: 'spec', command: '/spec K-1', label: 'next: /spec' });
    expect(nextStep('work', 'K-1')).toMatchObject({ kind: 'prompt', command: 'Work on K-1: build it from .work/K-1/spec.md.' });
    expect(nextStep('done', 'K-1')).toEqual({ kind: 'done', label: 'done · archive' });
    // TICK-1: no ticket text, no /spec; the work step doesn't need one.
    expect(nextStep('spec', 'K-1', false)).toEqual({ kind: 'ticket', phase: 'spec', label: 'No ticket yet' });
    expect(nextStep('work', 'K-1', false)).toMatchObject({ kind: 'prompt' });
  });

  it('spec ok moves to work, done moves to done, and nothing comes after (FLOW-2, FLOW-3)', () => {
    expect(phaseDone('spec')).toEqual({ phase: 'work', what: 'spec · approved → work' });
    expect(phaseDone('work')).toEqual({ phase: 'done', what: 'work · done' });
    expect(phaseDone('done')).toBeNull();
    expect([doneLabel('spec'), doneLabel('work')]).toEqual(['approve spec', 'done']);
    expect(moveTo('build', 'spec')).toEqual({ phase: 'spec', what: 'work → spec (moved)' });
    expect(moveTo('spec', 'testplan')).toBeNull();
  });

  it.each([
    ['spec', 'spec'],
    ['', 'spec'],
    ['done', 'done'],
    ['testplan', 'work'],
    ['arch-gate', 'work'],
    ['reproduce', 'work'],
    ['review', 'work'],
  ])('loads an old phase %s as %s (FLOW-4)', (old, now) => {
    expect(normalizePhase(old)).toBe(now);
  });
});

describe('cockpit.md, what agents know about Cockpit', () => {
  const md = readFileSync(path.join(__dirname, '..', '..', 'cockpit.md'), 'utf8');

  it('covers spec-first, free md files and the log (NOTE-1)', () => {
    expect(md).toMatch(/\.work\/<KEY>\//);
    expect(md).toMatch(/`ticket\.md` is the input and `spec\.md` is the agreed target/);
    expect(md).toMatch(/`\/spec <KEY>`/);
    expect(md).toMatch(/Build nothing before I ok the spec/);
    expect(md).toMatch(/one topic per file/);
    expect(md).toMatch(/Cockpit shows them to me/);
    expect(md).toMatch(/cockpit-cli\.js" log <KEY>/);
  });

  it('covers commits and PRs (NOTE-2)', () => {
    expect(md).toMatch(/Cockpit proposes commits/);
    expect(md).toMatch(/open a \*\*draft\*\* PR/);
    expect(md).toMatch(/Never merge, never force-push the base branch, and never commit `\.work\/`/);
    expect(md).toMatch(/comments on docs and diffs reach you as a prompt/);
  });

  it('stays short: at most 250 words, no phases, tests or file names it requires (NOTE-3)', () => {
    expect(md.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(250);
    expect(md).not.toMatch(/testplan|arch-gate|debrief|\/build|\/review|must write|always test/i);
  });

  it('lands in the data folder with that folder filled in, forward slashes', () => {
    const out = cockpitMd(md, 'C:\\Users\\me\\AppData\\Roaming\\cockpit');
    expect(out).toContain('node "C:/Users/me/AppData/Roaming/cockpit/cockpit-cli.js" log <KEY>');
    expect(out).not.toContain('{{DATA}}');
  });
});
