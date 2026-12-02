import DOMPurify from 'dompurify';
import { unsafeAttr, unsafeCss } from '../core/network';

// Its own instance: mermaid adds hooks to the shared one.
const purify = DOMPurify(window);
purify.addHook('afterSanitizeAttributes', (node) => {
  for (const a of [...(node.attributes ?? [])]) if (unsafeAttr(a.name, a.value)) node.removeAttributeNode(a);
});
purify.addHook('uponSanitizeElement', (node, data) => {
  if (data.tagName === 'style' && unsafeCss(node.textContent ?? '')) node.textContent = '';
});

/** The one way HTML from a doc or a chat gets into the page: no scripts, nothing from another machine (NET-1). */
export const sanitize = (html: string): string => purify.sanitize(html);
