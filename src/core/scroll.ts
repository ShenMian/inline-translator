import { isInsideOurs, isOurs } from './filter';
import type { Paragraph } from './types';

export interface ScrollAnchor {
  el: Element;
  top: number;
  scroller: Element | null;
}

function findScrolledContainer(el: Element): Element | null {
  let cur: Element | null = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (cur.scrollTop > 0 && cur.scrollHeight > cur.clientHeight) {
      const oy = getComputedStyle(cur).overflowY;
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/** Sample a non-fixed element currently visible in the viewport (or inner scroll container) so
 *  offscreen-above insertions keep the reading line steady. Covers both the synchronous
 *  placeholder reservation and the async translation settle in the same frame. */
export function captureScrollAnchor(ps: Paragraph[]): ScrollAnchor | null {
  if (document.hidden) return null;
  for (const p of ps) {
    const el = p.anchor.nodeType === Node.ELEMENT_NODE ? (p.anchor as Element) : p.anchor.parentElement;
    if (!el || el.ownerDocument !== document || !el.isConnected) continue;
    const sc = findScrolledContainer(el);
    if (sc) {
      const sr = sc.getBoundingClientRect();
      if (el.getBoundingClientRect().top < sr.bottom) {
        const x = Math.floor(sr.left + sr.width / 2);
        for (const ratio of [0.3, 0.5]) {
          const hit = document.elementFromPoint(x, Math.floor(sr.top + sr.height * ratio));
          if (hit && sc.contains(hit) && hit !== sc && !isOurs(hit) && !isInsideOurs(hit)) {
            return { el: hit, top: hit.getBoundingClientRect().top, scroller: sc };
          }
        }
      }
    }
  }
  if (window.scrollY <= 0) return null;
  const affectsViewport = ps.some((p) => {
    const el = p.anchor.nodeType === Node.ELEMENT_NODE ? (p.anchor as Element) : p.anchor.parentElement;
    return !!el && el.ownerDocument === document && el.isConnected && el.getBoundingClientRect().top < window.innerHeight;
  });
  if (!affectsViewport) return null;
  const x = Math.floor(window.innerWidth / 2);
  for (const ratio of [0.25, 0.5, 0.15]) {
    const hit = document.elementFromPoint(x, Math.floor(window.innerHeight * ratio));
    if (hit && hit !== document.body && hit !== document.documentElement && !isOurs(hit) && !isInsideOurs(hit)) {
      const pos = getComputedStyle(hit).position;
      if (pos !== 'fixed' && pos !== 'sticky') {
        return { el: hit, top: hit.getBoundingClientRect().top, scroller: null };
      }
    }
  }
  return null;
}

/** Translations inserted above the viewport/scroller grow content and push the reader down; scroll
 *  back by the same amount. A huge delta means unrelated layout churn, so leave it alone. */
export function restoreScrollAnchor(anchor: ScrollAnchor): void {
  if (!anchor.el.isConnected) return;
  const delta = anchor.el.getBoundingClientRect().top - anchor.top;
  if (anchor.scroller) {
    if (Math.abs(delta) > 1 && Math.abs(delta) < anchor.scroller.clientHeight * 3) {
      anchor.scroller.scrollTop += delta;
    }
  } else if (Math.abs(delta) > 1 && Math.abs(delta) < window.innerHeight * 2) {
    window.scrollBy(0, delta);
  }
}
