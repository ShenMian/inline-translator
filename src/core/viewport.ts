import { parentOrHost, styleOf } from './filter';
import type { Paragraph, WalkContext } from './types';

/** What the viewport observers need from the translation pipeline. */
export interface ViewportHost {
  enqueue(p: Paragraph): void;
}

/** Viewport-lazy queueing: a paragraph waits on an IntersectionObserver (its own, or one rooted at
 *  an enclosing scroll container) until it approaches the viewport. */
export class Viewport {
  private io: IntersectionObserver | null = null;
  private scrollerIos = new Map<Element, IntersectionObserver>();
  private ioTargets = new Map<Element, Paragraph[]>();
  private host: ViewportHost;

  constructor(host: ViewportHost) {
    this.host = host;
  }

  start(): void {
    this.io = new IntersectionObserver((entries) => this.onIntersect(entries, this.io), {
      rootMargin: '100% 0px 200% 0px',
      threshold: 0,
    });
  }

  stop(): void {
    this.io?.disconnect();
    this.io = null;
    for (const sio of this.scrollerIos.values()) sio.disconnect();
    this.scrollerIos.clear();
    this.ioTargets.clear();
  }

  /** Walk past display:contents wrappers (which have 0x0 client rects and never trigger IO). */
  private resolveIoTarget(p: Paragraph, ctx: WalkContext): Element | null {
    let cur: Element | null =
      p.anchor.nodeType === Node.ELEMENT_NODE ? (p.anchor as Element) : (p.anchor.parentElement ?? p.root);
    while (cur && cur.nodeType === Node.ELEMENT_NODE) {
      if (styleOf(cur, ctx).display !== 'contents') return cur;
      cur = parentOrHost(cur);
    }
    return null;
  }

  private onIntersect(entries: IntersectionObserverEntry[], obs: IntersectionObserver | null): void {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const ps = this.ioTargets.get(e.target);
      obs?.unobserve(e.target);
      this.ioTargets.delete(e.target);
      ps?.forEach((p) => this.host.enqueue(p));
    }
  }

  /** Find an enclosing inner scroll container (overflow-y: auto/scroll) so IO rootMargin expands its scrollport. */
  private findScrollRoot(el: Element, ctx: WalkContext): Element | null {
    let cur: Element | null = el.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const oy = styleOf(cur, ctx).overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && cur.clientHeight > 0 && cur.scrollHeight > cur.clientHeight + 4) {
        return cur;
      }
      cur = parentOrHost(cur);
    }
    return null;
  }

  private observerFor(target: Element, ctx: WalkContext): IntersectionObserver | null {
    const scroller = this.findScrollRoot(target, ctx);
    if (!scroller) return this.io;
    let sio = this.scrollerIos.get(scroller);
    if (!sio) {
      sio = new IntersectionObserver((entries) => this.onIntersect(entries, sio!), {
        root: scroller,
        rootMargin: '100% 0px 200% 0px',
        threshold: 0,
      });
      this.scrollerIos.set(scroller, sio);
    }
    return sio;
  }

  /** Hold `p` until its IO target approaches the viewport. False when there is no observable
   *  target (cross-document elements make IO unreliable), so the caller enqueues it directly. */
  observe(p: Paragraph, ctx: WalkContext): boolean {
    const target = this.resolveIoTarget(p, ctx);
    if (!target || target.ownerDocument !== document) return false;
    let list = this.ioTargets.get(target);
    if (!list) {
      list = [];
      this.ioTargets.set(target, list);
      this.observerFor(target, ctx)?.observe(target);
    }
    list.push(p);
    return true;
  }
}
