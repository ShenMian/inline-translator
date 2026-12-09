import type { EffectiveRule } from '../lib/rules';
import type { Settings } from '../lib/settings';
import { getShadow, isInsideOurs, isOurs, tagOf } from './filter';
import type { Watcher } from './observe';
import { injectStyles } from './render';
import type { Root } from './types';

/** What root discovery and style injection need from the engine. */
export interface RootsHost {
  readonly active: boolean;
  readonly base: { ignoreSel: string };
  readonly rule: EffectiveRule;
  readonly settings: Settings;
  readonly watcher: Watcher;
  scanRoot(root: Root, immediate?: boolean): void;
}

/** Shadow-root / same-origin-iframe discovery, plus one injected stylesheet per document or shadow root. */
export class Roots {
  private subRoots = new Set<Node>();
  private frameListeners = new WeakSet<HTMLIFrameElement>();
  private styleRoots = new Map<Document | ShadowRoot, () => void>();

  constructor(private host: RootsHost) {}

  applyStyles(root: Document | ShadowRoot): void {
    this.styleRoots.get(root)?.();
    this.styleRoots.set(root, injectStyles(root, this.host.rule.css, this.host.settings.style));
  }

  disposeStyles(): void {
    for (const dispose of this.styleRoots.values()) dispose();
    this.styleRoots.clear();
  }

  /** Swap the stylesheet in every root we already styled; the DOM and the cache stay untouched. */
  restyleAll(): void {
    for (const root of Array.from(this.styleRoots.keys())) this.applyStyles(root);
  }

  hasStyles(root: Document | ShadowRoot): boolean {
    return this.styleRoots.has(root);
  }

  stop(): void {
    this.subRoots.clear();
    this.disposeStyles();
  }

  /** Pierce shadow roots and same-origin iframes; cross-origin iframes get their own all_frames injection. */
  discoverSubRoots(root: Root): void {
    // Use nodeType rather than instanceof Element so cross-realm iframe elements match too
    const els =
      root.nodeType === Node.ELEMENT_NODE
        ? (root as Element).querySelectorAll('*')
        : (root as ShadowRoot).querySelectorAll('*');
    for (const el of Array.from(els)) {
      if (isOurs(el) || isInsideOurs(el)) continue;
      // Shadow/iframe piercing must honor ignore regions too, or chrome web components leak translations
      if (this.host.base.ignoreSel && el.closest(this.host.base.ignoreSel)) continue;
      const sr = getShadow(el);
      if (sr && !this.subRoots.has(sr)) {
        this.subRoots.add(sr);
        this.applyStyles(sr);
        this.host.scanRoot(sr);
        this.host.watcher.observe(sr);
      }
      if (tagOf(el) === 'IFRAME') {
        const frame = el as HTMLIFrameElement;
        const tryRegister = () => {
          if (!this.host.active) return;
          try {
            const doc = frame.contentDocument;
            if (doc?.body && !this.subRoots.has(doc.body)) {
              this.subRoots.add(doc.body);
              this.applyStyles(doc);
              // Cross-document elements make IO unreliable → enqueue directly
              this.host.scanRoot(doc.body, true);
              this.host.watcher.observe(doc.body);
            }
          } catch {
            // Cross-origin iframe inaccessible; covered by its own all_frames injection
          }
        };
        tryRegister();
        // The iframe may finish loading after the parent scan (or change src later)
        if (!this.frameListeners.has(frame)) {
          this.frameListeners.add(frame);
          frame.addEventListener('load', tryRegister);
        }
      }
    }
  }
}
