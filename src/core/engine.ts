import { cacheGet, cacheKey, cacheSet } from '../lib/cache';
import { isSameLang } from '../lib/lang';
import { joinSelectors, matchRules, type EffectiveRule } from '../lib/rules';
import type { Settings } from '../lib/settings';
import { BUILTIN_RULES } from '../rules/builtin';
import { getService, type TranslateService } from '../services';
import { isBlockedByAncestor, isGroup, isInsideOurs, isOurs } from './filter';
import { Mutations } from './mutations';
import { Watcher } from './observe';
import { Pipeline } from './pipeline';
import { removePending, removeWrapper, renderTranslation } from './render';
import { Roots } from './roots';
import { restore } from './serialize';
import type { Paragraph, Root, WalkContext } from './types';
import { Viewport } from './viewport';
import { extractParagraphs, isBlock } from './walk';

/** Strip in-page #anchor fragments while preserving HashRouter routes (#/path, #!/path). */
export function routeKey(url: string): string {
  const idx = url.indexOf('#');
  if (idx < 0) return url;
  const hash = url.slice(idx);
  return /^#!?\/.+/.test(hash) ? url : url.slice(0, idx);
}

/** Live engine state for the floating button / popup: busy drives the spinner, failed the retry affordance. */
export interface EngineStatus {
  active: boolean;
  busy: boolean;
  failed: number;
  error: string;
  /** False for config-type failures (e.g. 401) where retrying is futile until settings change. */
  errorRetryable: boolean;
}

/**
 * Engine orchestration: scan extraction → viewport-lazy translation → batched requests →
 * rich-text restore rendering → dynamic rescans. All state lives in WeakMap/expando, never in
 * DOM attributes, so our own mutations never trigger us.
 */
export class Engine {
  active = false;
  onStatus?: (s: EngineStatus) => void;

  /** @internal Shared with the split-out modules through their Host interfaces. */
  settings: Settings;
  /** @internal */
  service: TranslateService;
  /** @internal */
  rule: EffectiveRule;
  /** @internal */
  base: Omit<WalkContext, 'styles' | 'blockDesc' | 'shell' | 'onHidden'>;
  /** @internal */
  watcher: Watcher;
  private viewport: Viewport;
  private nodePara = new WeakMap<Node, Paragraph>();
  /** Last paragraph registered per root; clipped roots use it to survive host re-renders. */
  private rootPara = new WeakMap<Element, Paragraph>();
  /** @internal */
  wrappers = new Set<Paragraph>();
  private roots: Roots;
  private pipeline: Pipeline;

  private mutations: Mutations;
  private shadowTimer: ReturnType<typeof setTimeout> | null = null;
  private navCleanup: (() => void) | null = null;
  private lastRoute = routeKey(location.href);
  private destroyed = false;

  constructor(settings: Settings) {
    this.settings = settings;
    this.service = getService(settings);
    this.rule = matchRules(location.href, [...BUILTIN_RULES, ...settings.customRules]);
    this.base = this.baseFor(this.rule);
    this.mutations = new Mutations(this);
    this.pipeline = new Pipeline(this);
    this.viewport = new Viewport(this.pipeline);
    this.roots = new Roots(this);
    this.watcher = new Watcher(
      (containers, textMutated) => this.mutations.onMutations(containers, textMutated),
      () => this.restart(),
    );
  }

  private baseFor(rule: EffectiveRule): Omit<WalkContext, 'styles' | 'blockDesc' | 'shell' | 'onHidden'> {
    return {
      rule,
      onlySel: joinSelectors(rule.only),
      ignoreSel: joinSelectors(rule.ignore),
      blockSel: joinSelectors(rule.block),
      inlineSel: joinSelectors(rule.inline),
      keepSel: joinSelectors(rule.keep),
    };
  }

  /** @internal Whether `p` is still the live paragraph for its anchor (a rescan may have replaced it). */
  isCurrent(p: Paragraph): boolean {
    if (this.nodePara.get(p.anchor) !== p) return false;
    // A host re-render may reparent the old anchor under a new run node; the rescanned paragraph
    // then owns that ancestor while the old paragraph still points at the nested anchor.
    for (let n = p.anchor.parentNode; n && n !== p.root; n = n.parentNode) {
      if (n.nodeType === Node.ELEMENT_NODE) {
        const t = this.nodePara.get(n);
        if (t && t !== p) return false;
      }
    }
    return true;
  }

  private freshCtx(): WalkContext {
    return {
      ...this.base,
      styles: new WeakMap(),
      blockDesc: new WeakMap(),
      shell: new WeakMap(),
      onHidden: (el) => this.mutations.watchHidden(el),
    };
  }

  setActive(on: boolean): void {
    if (on) this.start();
    else this.stop();
  }

  start(): void {
    if (this.active || this.destroyed || !document.body) return;
    this.active = true;
    this.lastRoute = routeKey(location.href);
    this.roots.applyStyles(document);
    this.viewport.start();
    this.mutations.start();
    this.scanRoot(document.body);
    this.watcher.observe(document.body);
    this.watcher.observeDocument();
    this.bindNavigation();
    // Catch custom elements that attach shadow roots asynchronously shortly after document_idle
    this.shadowTimer = setTimeout(() => {
      this.shadowTimer = null;
      if (this.active && document.body) this.roots.discoverSubRoots(document.body);
    }, 900);
    this.emitStatus();
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    for (const p of this.wrappers) removeWrapper(p);
    this.wrappers.clear();
    this.nodePara = new WeakMap();
    this.rootPara = new WeakMap();
    this.viewport.stop();
    this.mutations.stop();
    this.watcher.disconnect();
    this.navCleanup?.();
    this.navCleanup = null;
    if (this.shadowTimer) clearTimeout(this.shadowTimer);
    this.shadowTimer = null;
    this.roots.stop();
    this.pipeline.stop();
    this.emitStatus();
  }

  destroy(): void {
    this.destroyed = true;
    this.stop();
    for (const p of this.wrappers) removeWrapper(p);
    this.wrappers.clear();
    this.roots.disposeStyles();
  }

  /** Spot-translate (or toggle off) the single paragraph block under the user's pointer (Alt-hover). */
  async toggleElement(el: Element): Promise<void> {
    if (this.destroyed || el.closest('[data-ilt-ui]')) return;
    for (const p of this.wrappers) {
      if (p.wrapper?.contains(el)) {
        this.drop(p);
        return;
      }
    }
    const ctx = this.freshCtx();
    let cur: Element = isGroup(el) && el.parentElement ? el.parentElement : el;
    const body = cur.ownerDocument?.body ?? document.body;
    while (cur.parentElement && cur !== body && !isBlock(cur, ctx)) cur = cur.parentElement;
    if (cur === body || cur === cur.ownerDocument?.documentElement || isBlockedByAncestor(cur, ctx)) return;

    const existing = Array.from(this.wrappers).filter(
      (p) => p.root === cur && (p.wrapper?.isConnected || p.pending?.isConnected),
    );
    if (existing.length > 0) {
      for (const p of existing) this.drop(p);
      return;
    }

    let ps = extractParagraphs(cur, ctx).filter((p) => !isSameLang(p.text, this.settings.targetLang));
    if (ps.length > 4) {
      const direct = ps.filter((p) => p.root === cur);
      ps = direct.length ? direct : [];
    }
    if (!ps.length) return;

    // A hovered container can cover units the page pass already owns. Building fresh paragraphs
    // for them would render a second translation and leave the older paragraph's indicator
    // orphaned at the same spot, so reuse what is live and only translate the free units.
    const live = new Set<Paragraph>();
    const free: Paragraph[] = [];
    for (const p of ps) {
      let owned = false;
      for (const n of p.nodes) {
        const t = this.nodePara.get(n);
        if (t && (t.wrapper?.isConnected || t.pending?.isConnected)) {
          live.add(t);
          owned = true;
        }
      }
      if (!owned) free.push(p);
    }
    if (live.size) {
      if (!free.length) {
        // Tapping a fully translated container toggles it off; in-flight units are left to finish.
        if (Array.from(live).every((p) => p.wrapper?.isConnected)) for (const p of live) this.drop(p);
        return;
      }
      ps = free;
    }

    const rootNode = cur.getRootNode();
    if (
      (rootNode.nodeType === Node.DOCUMENT_NODE || rootNode.nodeType === Node.DOCUMENT_FRAGMENT_NODE) &&
      !this.roots.hasStyles(rootNode as Document | ShadowRoot)
    ) {
      this.roots.applyStyles(rootNode as Document | ShadowRoot);
    }

    const to = this.settings.targetLang;
    const serviceId = this.service.id;
    const results = new Array<string>(ps.length).fill('');
    const missIdx: number[] = [];
    for (let i = 0; i < ps.length; i++) {
      const hit = cacheGet(cacheKey(serviceId, to, ps[i]!.rich));
      if (hit !== undefined) results[i] = hit;
      else missIdx.push(i);
    }
    if (missIdx.length) {
      for (const i of missIdx) {
        const p = ps[i]!;
        for (const n of p.nodes) this.nodePara.set(n, p);
        this.pipeline.showPending(p);
        this.wrappers.add(p);
      }
      try {
        const fetched = await this.service.translate(
          missIdx.map((i) => ps[i]!.rich),
          to,
        );
        missIdx.forEach((pIdx, j) => {
          const tr = fetched[j] ?? '';
          if (tr) {
            results[pIdx] = tr;
            cacheSet(cacheKey(serviceId, to, ps[pIdx]!.rich), tr);
          }
        });
      } catch (e) {
        console.warn('[ilt] hover translate failed:', e);
        return;
      } finally {
        for (const i of missIdx) {
          removePending(ps[i]!);
          this.pipeline.dropPending(ps[i]!);
        }
      }
    }
    if (this.destroyed) return;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i]!;
      const tr = results[i];
      if (!tr || !p.anchor.isConnected) continue;
      const nodes = restore(tr, p.tokens);
      if (!nodes.length) continue;
      renderTranslation(p, nodes, to, this.base.blockSel, this.base.inlineSel);
      this.wrappers.add(p);
      for (const n of p.nodes) this.nodePara.set(n, p);
    }
  }

  status(): EngineStatus {
    return { active: this.active, ...this.pipeline.status() };
  }

  /** Re-enqueue paragraphs that exhausted their automatic retries (manual recovery). */
  retryFailed(): void {
    this.pipeline.retryFailed();
  }

  /** @internal The pipeline reports state changes through this. */
  emitStatus(): void {
    this.onStatus?.(this.status());
  }

  updateSettings(s: Settings): void {
    const prev = this.settings;
    // Style is pure CSS, and rule edits change how the page is scanned; neither needs new requests.
    const oaChanged =
      s.service === 'openai' &&
      (s.openai.baseUrl !== prev.openai.baseUrl ||
        s.openai.apiKey !== prev.openai.apiKey ||
        s.openai.model !== prev.openai.model);
    const retranslate = this.active && (s.targetLang !== prev.targetLang || s.service !== prev.service || oaChanged);
    const rulesChanged = this.active && JSON.stringify(s.customRules) !== JSON.stringify(prev.customRules);
    const styleChanged = this.active && s.style !== prev.style;
    const pendingChanged = this.active && s.pending !== prev.pending;
    const nextRule = matchRules(location.href, [...BUILTIN_RULES, ...s.customRules]);
    const siteRuleChanged = this.active && JSON.stringify(nextRule) !== JSON.stringify(this.rule);
    this.settings = s;
    this.service = getService(s);
    this.rule = nextRule;
    this.base = this.baseFor(nextRule);
    if (!this.active) {
      if (s.style !== prev.style) this.roots.restyleAll();
      return;
    }
    if (retranslate || rulesChanged || siteRuleChanged) {
      this.stop();
      this.start();
    } else if (styleChanged) {
      this.roots.restyleAll();
    }
    if (pendingChanged) {
      // Restyle live indicators in place; in-flight requests and results stay untouched
      for (const p of this.wrappers) {
        if (!p.pending) continue;
        removePending(p);
        this.pipeline.showPending(p);
      }
    }
  }

  private bindNavigation(): void {
    this.navCleanup?.();
    const onNav = () => {
      if (!this.active) return;
      if (routeKey(location.href) !== this.lastRoute && document.body) {
        this.mutations.scheduleRescan(new Set([document.body]));
      }
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted && this.active && document.body) this.mutations.scheduleRescan(new Set([document.body]));
    };
    window.addEventListener('popstate', onNav);
    window.addEventListener('hashchange', onNav);
    window.addEventListener('pageshow', onPageShow);
    const nav = (window as { navigation?: EventTarget }).navigation;
    nav?.addEventListener('navigatesuccess', onNav);
    this.navCleanup = () => {
      window.removeEventListener('popstate', onNav);
      window.removeEventListener('hashchange', onNav);
      window.removeEventListener('pageshow', onPageShow);
      nav?.removeEventListener('navigatesuccess', onNav);
    };
  }

  private restart(): void {
    this.stop();
    this.start();
  }

  // ---------- scan & register ----------

  /** @internal Used by root discovery to scan newly found shadow roots and iframes. */
  scanRoot(root: Root, immediate = false): void {
    const ctx = this.freshCtx();
    for (const p of extractParagraphs(root, ctx)) this.register(p, ctx, immediate);
    this.roots.discoverSubRoots(root);
  }

  private adopt(prev: Paragraph, p: Paragraph): void {
    for (const n of p.nodes) this.nodePara.set(n, prev);
    prev.nodes = p.nodes;
    prev.anchor = p.anchor;
    this.rootPara.set(p.root, prev);
  }

  /** @internal Remove a paragraph's translation/indicator and every pointer the engine keeps to it. */
  drop(p: Paragraph): void {
    removeWrapper(p);
    this.pipeline.dropPending(p);
    this.wrappers.delete(p);
    if (this.rootPara.get(p.root) === p) this.rootPara.delete(p.root);
    for (const n of p.nodes) if (this.nodePara.get(n) === p) this.nodePara.delete(n);
  }

  private register(p: Paragraph, ctx: WalkContext, immediate = false): void {
    if (isSameLang(p.text, this.settings.targetLang)) return;
    const existing = this.nodePara.get(p.anchor);
    if (existing) {
      if (existing.hash === p.hash && (existing.wrapper?.isConnected || existing.pending?.isConnected)) {
        this.rootPara.set(p.root, existing);
        return;
      }
      removeWrapper(existing);
      this.wrappers.delete(existing);
      if (this.rootPara.get(p.root) === existing) this.rootPara.delete(p.root);
    } else {
      // Pages append/replace inline nodes inside a run, which moves its anchor. Adopt the live
      // translation for the same source (keep its token snapshot, whose markers already match)
      // instead of stacking another copy; a changed source drops the stale wrapper first.
      const prevs = new Set<Paragraph>();
      for (const n of p.nodes) {
        const t = this.nodePara.get(n);
        if (t && t.root === p.root && (t.wrapper?.isConnected || t.pending?.isConnected)) prevs.add(t);
      }
      const prev = prevs.size === 1 ? prevs.values().next().value : undefined;
      if (prev && prev.wrapper?.isConnected && prev.hash === p.hash) {
        this.adopt(prev, p);
        return;
      }
      for (const t of prevs) {
        removeWrapper(t);
        this.wrappers.delete(t);
        if (this.rootPara.get(p.root) === t) this.rootPara.delete(p.root);
        for (const n of t.nodes) if (this.nodePara.get(n) === t) this.nodePara.delete(n);
      }
      // A measured/clipped root can be re-rendered with brand-new text nodes while our wrapper
      // (placed outside it) stays connected. Re-point that wrapper instead of removing and
      // re-inserting it, whose width blip would re-arm the host's resize/truncate loop.
      const rooted = this.rootPara.get(p.root);
      if (rooted && rooted.wrapper?.isConnected && !p.root.contains(rooted.wrapper)) {
        if (rooted.hash === p.hash) {
          this.adopt(rooted, p);
          return;
        }
        removeWrapper(rooted);
        this.wrappers.delete(rooted);
        if (this.rootPara.get(p.root) === rooted) this.rootPara.delete(p.root);
        for (const n of rooted.nodes) if (this.nodePara.get(n) === rooted) this.nodePara.delete(n);
      }
    }
    for (const n of p.nodes) this.nodePara.set(n, p);
    this.rootPara.set(p.root, p);
    if (immediate || !this.viewport.observe(p, ctx)) this.pipeline.enqueue(p);
  }

  // ---------- dynamic rescan ----------

  /** @internal Used by the rescan scheduler. */
  rescan(containers: Set<Element>): void {
    if (!this.active) return;
    const route = routeKey(location.href);
    if (route !== this.lastRoute) {
      this.lastRoute = route;
      const prevRule = JSON.stringify(this.rule);
      this.updateSettings(this.settings); // re-match rules for the current URL
      // If updateSettings didn't already restart due to a rule change, scan the new route view
      if (this.active && JSON.stringify(this.rule) === prevRule && document.body) {
        this.scanRoot(document.body);
        this.cleanup();
      }
      return;
    }
    // Drop containers nested in others or inside skip/atomic ancestors, then walk up to block boundaries
    const ctx = this.freshCtx();
    const list = Array.from(containers).filter(
      (c) => c.isConnected && !isOurs(c) && !isInsideOurs(c) && !isBlockedByAncestor(c, ctx),
    );
    const roots = new Set<Element>();
    for (let c of list) {
      if (list.some((other) => other !== c && other.contains(c))) continue;
      const body = c.ownerDocument?.body ?? document.body;
      while (c.parentElement && c !== body && !isBlock(c, ctx)) c = c.parentElement;
      if (!isBlockedByAncestor(c, ctx)) roots.add(c);
    }
    for (const r of roots) {
      const immediate = r.ownerDocument !== document;
      const ps = extractParagraphs(r, ctx);
      for (const p of ps) this.register(p, ctx, immediate);
      this.roots.discoverSubRoots(r);
    }
    this.cleanup();
  }

  /** Remove orphan translations/spinners whose anchor is gone or whose source was rescanned. */
  private cleanup(): void {
    for (const p of this.wrappers) {
      const external = !!p.wrapper && !p.root.contains(p.wrapper);
      if (
        !this.isCurrent(p) ||
        !(p.wrapper ?? p.pending)?.isConnected ||
        !(p.anchor.isConnected || (external && p.root.isConnected))
      ) {
        this.drop(p);
      }
    }
    if (this.pipeline.pruneDisconnected()) this.emitStatus();
  }
}