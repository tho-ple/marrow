import { describe, expect, it } from 'vitest';
import { featureForBranch, featureStrip, featureTitle, parseDocMeta, parseFeatures, parseTasks, taskProgress } from './speckit';

const SPEC = `# Feature Specification: Photo albums

**Feature Branch**: \`002-photo-albums\`
**Created**: 2026-11-29
**Status**: Draft
**Input**: User description: "albums"
`;

const TASKS = `# Tasks: Photo albums

## Format: \`[ID] [P?] [Story] Description\`

## Phase 1: Setup (Shared Infrastructure)

- [x] T001 Create project structure per implementation plan
- [X] T002 [P] Configure linting and formatting tools

## Phase 3: User Story 1 - Make an album (Priority: P1) 🎯 MVP

### Implementation for User Story 1

- [ ] T010 [P] [US1] Contract test for /albums in tests/contract/test_albums.py
- [ ] T014 [US1] Implement AlbumService in src/services/album.py (depends on T012, T013)
`;

describe('spec-kit feature folders', () => {
  it('finds numbered and timestamped feature folders, oldest first, and ignores the rest', () => {
    const f = parseFeatures(['010-search', 'notes', '002-photo-albums', '20261129-101500-quick-fix', '01-too-short']);
    expect(f.map((x) => [x.key, x.name])).toEqual([
      ['002-photo-albums', 'photo albums'],
      ['010-search', 'search'],
      ['20261129-101500-quick-fix', 'quick fix'],
    ]);
  });

  it('matches the feature named like the branch', () => {
    const f = parseFeatures(['002-photo-albums']);
    expect(featureForBranch('002-photo-albums', f)?.key).toBe('002-photo-albums');
    expect(featureForBranch('feature/002-photo-albums', f)?.key).toBe('002-photo-albums');
    expect(featureForBranch('main', f)).toBeNull();
    expect(featureForBranch(null, f)).toBeNull();
  });

  it('takes the title from spec.md and falls back to the folder name for a template placeholder', () => {
    const [f] = parseFeatures(['002-photo-albums']);
    expect(featureTitle(f, SPEC)).toBe('Photo albums');
    expect(featureTitle(f, '# Feature Specification: [FEATURE NAME]\n**Status**: Draft')).toBe('Photo albums');
    expect(featureTitle(f, null)).toBe('Photo albums');
    expect(parseDocMeta(SPEC)).toEqual({ title: 'Photo albums', status: 'Draft', created: '2026-11-29' });
  });
});

describe('spec-kit tasks.md', () => {
  it('reads IDs, done, [P], story and phase', () => {
    const t = parseTasks(TASKS);
    expect(t.map((x) => [x.id, x.done, x.parallel, x.story])).toEqual([
      ['T001', true, false, null],
      ['T002', true, true, null],
      ['T010', false, true, 'US1'],
      ['T014', false, false, 'US1'],
    ]);
    expect(t[2].text).toBe('Contract test for /albums in tests/contract/test_albums.py');
    expect(t[3].phase).toBe('Phase 3: User Story 1 - Make an album (Priority: P1) 🎯 MVP');
    expect(taskProgress(t)).toEqual({ done: 2, total: 4, current: 'Phase 3: User Story 1 - Make an album (Priority: P1) 🎯 MVP' });
  });

  it('reads plain checkbox lines without IDs too', () => {
    expect(parseTasks('- [ ] write docs\n- [x] ship').map((x) => [x.id, x.text, x.done])).toEqual([
      [null, 'write docs', false],
      [null, 'ship', true],
    ]);
  });
});

describe('spec-kit strip', () => {
  const doc = (rel: string, md = `# ${rel}\n`, changed = false) => ({ rel, md, changed });

  it('a draft spec waits for me', () => {
    const s = featureStrip({ docs: [doc('spec.md', SPEC)], working: false });
    expect(s.map((x) => [x.label, x.state, x.note])).toEqual([['spec', 'wait', 'draft']]);
  });

  it('puts the docs in spec-kit order, counts tasks and checklists', () => {
    const docs = [
      doc('spec.md', SPEC.replace('Draft', 'Approved')),
      doc('tasks.md', TASKS, true),
      doc('research.md'),
      doc('plan.md'),
      doc('contracts/api.md'),
      doc('checklists/requirements.md', '- [x] CHK001 Clear\n- [ ] CHK002 Testable\n'),
    ];
    const s = featureStrip({ docs, working: true });
    expect(s.map((x) => [x.kind, x.label, x.state, x.note, x.changed])).toEqual([
      ['spec', 'spec', 'done', 'approved', false],
      ['doc', 'plan', 'done', null, false],
      ['doc', 'research', 'done', null, false],
      ['doc', 'tasks', 'now', '2/4', true],
      ['checks', 'requirements checklist', 'todo', '1/2', false],
    ]);
  });

  it('without tasks.md the newest doc is "now" while the agent works; no spec yet is a todo', () => {
    const s = featureStrip({ docs: [doc('spec.md', SPEC.replace('Draft', 'Ready')), doc('plan.md')], working: true });
    expect(s.map((x) => [x.label, x.state])).toEqual([['spec', 'done'], ['plan', 'now']]);
    expect(featureStrip({ docs: [], working: false }).map((x) => [x.label, x.state])).toEqual([['spec', 'todo']]);
  });

  it('all tasks ticked is done', () => {
    const s = featureStrip({ docs: [doc('tasks.md', '- [x] T001 a\n- [x] T002 b')], working: true });
    expect(s.find((x) => x.label === 'tasks')).toMatchObject({ state: 'done', note: '2/2' });
  });
});
