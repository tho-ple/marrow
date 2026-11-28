import { describe, expect, it } from 'vitest';
import { attach, clickTarget, deriveLane, detach, emptyLinks, moveByHand, place, workItemOf, type Lane } from './board';
import type { SessionStatus } from './status';

describe('card lanes', () => {
  const cases: Array<[SessionStatus[], boolean, Lane]> = [
    [['needs-input', 'working'], false, 'needs-me'],
    [['needs-input'], true, 'needs-me'],
    [['working', 'ready'], false, 'working'],
    [['working'], true, 'working'],
    [['ready'], true, 'in-review'],
    [[], true, 'in-review'],
    [['ready'], false, 'idle'],
    [[], false, 'idle'],
  ];
  it.each(cases)('sessions %j with review phase %s land in %s, first match wins', (statuses, review, lane) => {
    expect(deriveLane(statuses, review)).toBe(lane);
  });

  it('moves a card by itself only when its lane changes, and a move by hand sticks until then', () => {
    let p = place(undefined, 'idle');
    expect(p.lane).toBe('idle');
    p = moveByHand(p, 'in-review', 'idle');
    expect(place(p, 'idle').lane).toBe('in-review'); // nothing changed: stays where I put it
    p = place(p, 'working');
    expect(p.lane).toBe('working'); // state changed: moves again
    expect(place(p, 'working')).toEqual(p);
  });
});

describe('which work item a session belongs to', () => {
  it('keeps an attach or detach I made, over the work item it was started for', () => {
    let links = emptyLinks();
    const adhoc = { id: 's1', ticket: null };
    const started = { id: 's2', ticket: 'COCKPIT-1' };
    expect(workItemOf(adhoc, links)).toBeNull();
    links = attach(links, 's1', 'COCKPIT-2');
    expect(workItemOf(adhoc, links)).toBe('COCKPIT-2');
    links = detach(links, 's2');
    expect(workItemOf(started, links)).toBeNull();
    // a later hook update of the session doesn't touch the links
    expect(workItemOf({ ...adhoc }, JSON.parse(JSON.stringify(links)))).toBe('COCKPIT-2');
  });
});

describe('clicking a card', () => {
  const s = (id: string, updatedAt = '2026-11-28T10:00:00Z') => ({ id, updatedAt });

  it('jumps to the tab of the live session I focused last', () => {
    const tabs = new Map([
      ['a', 'tab-a'],
      ['b', 'tab-b'],
    ]);
    expect(clickTarget([s('a'), s('b')], ['b', 'a'], tabs)).toEqual({ kind: 'tab', tab: 'tab-b', session: 'b' });
  });

  it('offers to resume a session that runs outside Cockpit', () => {
    expect(clickTarget([s('x')], [], new Map())).toEqual({ kind: 'resume', session: 'x' });
  });

  it('opens the detail when no session is live', () => {
    expect(clickTarget([], ['a'], new Map())).toEqual({ kind: 'detail' });
  });
});
