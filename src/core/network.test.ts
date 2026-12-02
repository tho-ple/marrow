import { describe, expect, it } from 'vitest';
import { blockedReason, unsafeAttr, unsafeCss, unsafeSource, unsafeSrcset } from './network';

describe('NET-1: the request guard', () => {
  it('lets the app and local files through', () => {
    for (const u of ['file:///C:/app/dist/renderer/index.html', 'file:///c:/Mein%20Ordner/100%25/a.png', 'file:///C:/a%20b/x.png?v=1#f', 'data:image/png;base64,AA', 'blob:file:///x', 'devtools://devtools/x.js', 'chrome-error://chromewebdata/']) expect(blockedReason(u), u).toBeNull();
    expect(blockedReason('file:///home/me/x.png', false)).toBeNull();
  });

  it('stops every way to name another machine', () => {
    const b = '\\';
    for (const u of [
      'https://example.com/x',
      'ws://example.com',
      'file://host/x.png',
      'FILE://host/x.png',
      'file://host@80/x.png',
      'file://localhost/C:/x.png',
      'file:////host/x.png',
      'file://///host/share/x.png',
      'file:///%2Fhost/share',
      'file:///%2f%2fhost/share',
      'file:///%5C%5Chost/share',
      'file:///%255C%255Chost/share',
      'file:///%25252F%25252Fhost/share',
      `file:${b}${b}host${b}x.png`,
      `file:///${b}${b}host${b}x.png`,
      `file://${b}${b}host${b}x.png`,
      'file:/%5Chost/x.png',
      'file:///%3F%3F/UNC/host/share',
      'file:///./UNC/host/share',
      'file:///%E0%5C%5Chost/x',
    ])
      expect(blockedReason(u), u).not.toBeNull();
    expect(blockedReason('file:////host/x', false)).not.toBeNull();
  });
});

describe('NET-1: what the sanitizer drops', () => {
  it('takes out sources on another machine and file: URLs, keeps the rest', () => {
    for (const v of ['//host/x.png', '\\\\host\\x.png', '/\\host/x', ' \n//host/x', '/\t/host/x', 'file:///C:/x.png', 'FILE://host/x', 'fi\nle://host/x', '%2F%2Fhost/x', '%5c%5chost']) expect(unsafeSource(v), v).toBe(true);
    for (const v of ['shot.png', './a/b.png', '/a/b.png', '#top', 'https://example.com/a//b', 'data:image/png;base64,iVBOR//8', 'mailto:a@b.c', 'docs/100%.md']) expect(unsafeSource(v), v).toBe(false);
    expect(unsafeSrcset('a.png 1x, //host/b.png 2x')).toBe(true);
    expect(unsafeSrcset('a.png 1x, b.png 2x')).toBe(false);
  });

  it('reads CSS the way a browser would', () => {
    for (const c of ['background: url(//host/x)', 'background:URL( "//host" )', 'background: u\\72l(//host)', 'background: image-set("//host/x" 1x)', '@import "//host/x.css";', '@import url(x.css)', 'background: url(x.png)', 'background: url(data:image/png;base64,AA), url(//host/x)', 'a{background:/*x*/url(/**/file://host)}']) expect(unsafeCss(c), c).toBe(true);
    for (const c of ['color: red; width: 50%', 'fill: url(#grad)', 'background: url("data:image/png;base64,AA==")']) expect(unsafeCss(c), c).toBe(false);
  });

  it('covers every attribute that loads, and only those', () => {
    for (const n of ['src', 'HREF', 'xlink:href', 'poster', 'background', 'srcset', 'data']) expect(unsafeAttr(n, '//host/x'), n).toBe(true);
    expect(unsafeAttr('style', 'background:url(//host)')).toBe(true);
    expect(unsafeAttr('filter', 'url(//host/f.svg#a)')).toBe(true);
    expect(unsafeAttr('fill', 'url(#grad)')).toBe(false);
    expect(unsafeAttr('title', '//host/x and url(x)')).toBe(false);
    expect(unsafeAttr('alt', 'C:\\x')).toBe(false);
  });
});
