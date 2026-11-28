import { describe, expect, it } from 'vitest';
import { resolveLink } from './links';

describe('links inside a document', () => {
  it('opens a relative link to another markdown file from the same folder', () => {
    expect(resolveLink('.work/A-1/testplan.md', 'spec.md')).toEqual({ kind: 'doc', rel: '.work/A-1/spec.md', anchor: null });
    expect(resolveLink('.work/A-1/testplan.md', '../../README.md')).toEqual({ kind: 'doc', rel: 'README.md', anchor: null });
  });

  it('keeps the section a link points to', () => {
    expect(resolveLink('a/b.md', 'c.md#open-decision-g1')).toEqual({ kind: 'doc', rel: 'a/c.md', anchor: 'open-decision-g1' });
    expect(resolveLink('a/b.md', '#in-short')).toEqual({ kind: 'anchor', id: 'in-short' });
  });

  it('never follows a link out of the opened folder', () => {
    expect(resolveLink('a/b.md', '../../secret.md')).toEqual({ kind: 'none' });
    expect(resolveLink('b.md', 'C:/Windows/win.ini')).toEqual({ kind: 'none' });
  });

  it('sends web links to the browser and ignores other schemes', () => {
    expect(resolveLink('b.md', 'https://example.com/x')).toEqual({ kind: 'external', url: 'https://example.com/x' });
    expect(resolveLink('b.md', 'javascript:alert(1)')).toEqual({ kind: 'none' });
    expect(resolveLink('b.md', 'file:///C:/x.md')).toEqual({ kind: 'none' });
  });

  it('treats a link to a non-markdown file as a file to show, not a doc to open', () => {
    expect(resolveLink('.work/A-1/spec.md', 'evidence/before.png')).toEqual({ kind: 'file', rel: '.work/A-1/evidence/before.png' });
  });
});
