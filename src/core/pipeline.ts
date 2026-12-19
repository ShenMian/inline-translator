import { cacheGet, cacheKey, cacheSet } from '../lib/cache';
import type { Settings } from '../lib/settings';
import { ServiceError, type TranslateService } from '../services';
import { hasExternalSpot, measureLines, removePending, removeWrapper, renderPending, renderPendingSkeleton, renderTranslation } from './render';
import { captureScrollAnchor, restoreScrollAnchor } from './scroll';
import { restore } from './serialize';
import type { Paragraph } from './types';

const BATCH_ITEMS = 8;
const BATCH_CHARS = 3500;
const BATCH_DELAY = 300;
const BATCH_MAX_WAIT = 1200;
const MAX_INFLIGHT = 2;
const MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY = 1200;
/** Cap DOM work per frame so a cache-warm rescan never blocks input for long. */
const RENDER_CHUNK = 80;

/** What the translation pipeline needs from the engine. */
export interface PipelineHost {
  readonly active: boolean;
  readonly settings: Settings;
  readonly service: TranslateService;
  readonly base: { readonly blockSel: string; readonly inlineSel: string };
  readonly wrappers: Set<Paragraph>;
  isCurrent(p: Paragraph): boolean;
  drop(p: Paragraph): void;
  emitStatus(): void;
}

export interface PipelineStatus {
  busy: boolean;
  failed: number;
  error: string;
  errorRetryable: boolean;
}

/** Batching, retry and per-frame rendering: everything between "this paragraph is visible" and
 *  "its translation is in the DOM". */
export class Pipeline {
  private queue: Paragraph[] = [];
  private queueChars = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private firstQueuedAt = 0;
  private inflight = 0;
  private inflightCtrls = new Set<AbortController>();
  /** Unique cache keys currently on the wire → every paragraph waiting on that key. */
  private inflightKeys = new Map<string, Set<Paragraph>>();

  private attempts = new WeakMap<Paragraph, number>();
  private failed = new Set<Paragraph>();
  private retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private retryScheduled = 0;
  private lastError = '';
  private lastErrorRetryable = true;

  /** Pending DOM writes, coalesced into one animation frame (map dedupes repeat results). */
  private renderQueue = new Map<Paragraph, string>();
  private frameCancel: (() => void) | null = null;
  /** Skeleton indicators waiting for their batched geometry read + insert. */
  private pendingQueue = new Set<Paragraph>();

  private host: PipelineHost;

  constructor(host: PipelineHost) {
    this.host = host;
  }

  status(): PipelineStatus {
    return {
      busy: this.queue.length > 0 || this.inflight > 0 || this.retryScheduled > 0,
      failed: this.failed.size,
      error: this.lastError,
      errorRetryable: this.lastErrorRetryable,
    };
  }

  stop(): void {
    this.queue = [];
    this.queueChars = 0;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    for (const t of this.retryTimers) clearTimeout(t);
    this.retryTimers.clear();
    this.retryScheduled = 0;
    for (const c of this.inflightCtrls) c.abort();
    this.inflightCtrls.clear();
    this.inflightKeys.clear();
    this.failed.clear();
    this.attempts = new WeakMap();
    this.lastError = '';
    this.lastErrorRetryable = true;
    this.frameCancel?.();
    this.frameCancel = null;
    this.renderQueue.clear();
    this.pendingQueue.clear();
  }

  /** Re-enqueue paragraphs that exhausted their automatic retries (manual recovery). */
  retryFailed(): void {
    if (!this.host.active) return;
    const list = Array.from(this.failed);
    this.failed.clear();
    this.lastError = '';
    this.lastErrorRetryable = true;
    for (const p of list) {
      this.attempts.delete(p);
      if (p.anchor.isConnected && this.host.isCurrent(p)) this.enqueue(p);
      else this.discard(p);
    }
    this.host.emitStatus();
  }

  /** Drop any failed unit whose anchor is gone; returns whether anything was pruned. */
  pruneDisconnected(): boolean {
    let pruned = false;
    for (const p of this.failed) {
      if (!p.anchor.isConnected || !this.host.isCurrent(p)) {
        this.failed.delete(p);
        pruned = true;
      }
    }
    return pruned;
  }

  /** Forget a unit the engine no longer tracks: a rescan may hand its source to a fresh
   *  paragraph, so any indicator or wrapper still pointing at the old spot must go with it. */
  private discard(p: Paragraph): void {
    this.attempts.delete(p);
    this.failed.delete(p);
    this.host.drop(p);
  }

  enqueue(p: Paragraph): void {
    if (!this.host.active || !this.host.isCurrent(p)) return;
    const key = cacheKey(this.host.service.id, this.host.settings.targetLang, p.rich);
    const cached = cacheGet(key);
    if (cached !== undefined) {
      this.scheduleRender(p, cached);
      return;
    }
    const waiters = this.inflightKeys.get(key);
    if (waiters) {
      waiters.add(p);
      this.showPending(p);
      this.host.wrappers.add(p);
      return;
    }
    this.queue.push(p);
    this.queueChars += p.rich.length;
    this.showPending(p);
    this.host.wrappers.add(p);
    if (this.queue.length === 1 && this.inflight === 0) this.host.emitStatus();
    const now = Date.now();
    if (!this.firstQueuedAt) this.firstQueuedAt = now;
    if (this.queue.length >= BATCH_ITEMS || this.queueChars >= BATCH_CHARS || now - this.firstQueuedAt >= BATCH_MAX_WAIT) {
      this.flush();
    } else {
      // Debounce flushes only while more units keep arriving, capped by BATCH_MAX_WAIT so a
      // single short page still flushes after BATCH_DELAY.
      const remain = this.firstQueuedAt + BATCH_MAX_WAIT - now;
      if (remain <= 0) {
        this.flush();
      } else {
        if (this.flushTimer) clearTimeout(this.flushTimer);
        this.flushTimer = setTimeout(() => this.flush(), Math.min(BATCH_DELAY, remain));
      }
    }
  }

  showPending(p: Paragraph): void {
    // A placeholder in the flow changes a clipped/measured host's width and re-arms the very
    // re-render loop the external placement is avoiding; wait without an indicator instead.
    if (hasExternalSpot(p)) return;
    if (this.host.settings.pending === 'skeleton') {
      this.pendingQueue.add(p);
      this.scheduleRenderFlush();
    } else {
      renderPending(p);
    }
  }

  /** Forget a queued skeleton whose unit is being dropped. */
  dropPending(p: Paragraph): void {
    this.pendingQueue.delete(p);
  }

  /** Skeleton geometry forces layout: batch all reads, then all writes, once per frame. */
  private takePendings(): Paragraph[] {
    const list: Paragraph[] = [];
    for (const p of Array.from(this.pendingQueue)) {
      if (!this.host.isCurrent(p) || !p.anchor.isConnected) {
        this.discard(p);
        continue;
      }
      if (p.wrapper || p.pending) {
        this.pendingQueue.delete(p);
        continue;
      }
      list.push(p);
      if (list.length >= RENDER_CHUNK) break;
    }
    for (const p of list) this.pendingQueue.delete(p);
    return list;
  }

  private renderPendings(list: Paragraph[]): void {
    const measured = list.map((p) => [p, measureLines(p.nodes, p.anchor)] as const);
    for (const [p, lines] of measured) {
      // Unmeasurable source (hidden mid-flight): the ring needs no geometry
      if (lines.length) renderPendingSkeleton(p, lines, this.host.base.blockSel, this.host.base.inlineSel);
      else renderPending(p);
      this.host.wrappers.add(p);
    }
  }

  private flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (!this.queue.length) {
      this.firstQueuedAt = 0;
      return;
    }
    while (this.queue.length && this.inflight < MAX_INFLIGHT) {
      let take = 0;
      let chars = 0;
      while (take < this.queue.length && take < BATCH_ITEMS) {
        const len = this.queue[take]!.rich.length;
        if (take > 0 && chars + len > BATCH_CHARS) break;
        chars += len;
        take++;
      }
      const batch = this.queue.splice(0, take);
      this.queueChars = Math.max(0, this.queueChars - chars);
      if (!this.queue.length) this.firstQueuedAt = 0;
      this.dispatchBatch(batch);
    }
  }

  private dispatchBatch(batch: Paragraph[]): void {
    this.inflight++;
    const ctrl = new AbortController();
    this.inflightCtrls.add(ctrl);
    const to = this.host.settings.targetLang;
    const serviceId = this.host.service.id;
    // Collapse identical units inside the batch and register their keys so duplicates arriving
    // while the request is in flight join the same waiter set instead of sending another request.
    const entries: { key: string; text: string; paras: Set<Paragraph> }[] = [];
    const byKey = new Map<string, (typeof entries)[number]>();
    for (const p of batch) {
      const key = cacheKey(serviceId, to, p.rich);
      let entry = byKey.get(key);
      if (!entry) {
        entry = { key, text: p.rich, paras: new Set() };
        byKey.set(key, entry);
        entries.push(entry);
      }
      entry.paras.add(p);
    }
    for (const entry of entries) this.inflightKeys.set(entry.key, entry.paras);
    const takeWaiters = (key: string, fallback: Set<Paragraph>): Set<Paragraph> => {
      const set = this.inflightKeys.get(key) ?? fallback;
      if (this.inflightKeys.get(key) === set) this.inflightKeys.delete(key);
      return set;
    };
    this.host.service
      .translate(entries.map((e) => e.text), to, ctrl.signal)
      .then((results) => {
        results.forEach((tr, i) => {
          const entry = entries[i];
          if (!entry) return;
          const paras = takeWaiters(entry.key, entry.paras);
          // Empty result = this unit failed while its siblings may have succeeded; retry it alone
          if (!tr) {
            this.lastError = 'Translation service returned an empty result.';
            this.lastErrorRetryable = true;
            for (const p of paras) this.handleItemFailure(p, true);
            return;
          }
          cacheSet(entry.key, tr);
          for (const p of paras) this.scheduleRender(p, tr);
        });
        // A short response leaves the tail unaddressed; retry those units instead of dropping them
        for (let i = results.length; i < entries.length; i++) {
          const entry = entries[i]!;
          this.lastError = 'Translation service returned fewer results than requested.';
          this.lastErrorRetryable = true;
          for (const p of takeWaiters(entry.key, entry.paras)) this.handleItemFailure(p, true);
        }
      })
      .catch((e) => {
        // Aborts come from stop(): no user-visible failure to report
        if (ctrl.signal.aborted) return;
        const retryable = e instanceof ServiceError ? e.retryable : true;
        const retryAfterMs = e instanceof ServiceError ? e.retryAfterMs : undefined;
        this.lastError = e instanceof Error ? e.message : String(e);
        this.lastErrorRetryable = retryable;
        console.warn('[ilt] translate failed:', e);
        for (const entry of entries) {
          for (const p of takeWaiters(entry.key, entry.paras)) this.handleItemFailure(p, retryable, retryAfterMs);
        }
      })
      .finally(() => {
        for (const entry of entries) {
          if (this.inflightKeys.get(entry.key) === entry.paras) this.inflightKeys.delete(entry.key);
        }
        this.inflight--;
        this.inflightCtrls.delete(ctrl);
        if (this.host.active && this.queue.length) this.flush();
        this.host.emitStatus();
      });
  }

  /** Bounded exponential-backoff retry for a failed unit; mark it failed once attempts run out. */
  private handleItemFailure(p: Paragraph, retryable: boolean, retryAfterMs?: number): void {
    if (!this.host.active) return;
    if (!p.anchor.isConnected || !this.host.isCurrent(p)) {
      this.discard(p);
      return;
    }
    const n = (this.attempts.get(p) ?? 0) + 1;
    this.attempts.set(p, n);
    if (retryable && n < MAX_ATTEMPTS) {
      this.retryScheduled++;
      // Honor the server's Retry-After cooldown, but never retry sooner than our own backoff
      const delay = Math.max(retryAfterMs ?? 0, RETRY_BASE_DELAY * 2 ** (n - 1));
      const t = setTimeout(() => {
        this.retryTimers.delete(t);
        this.retryScheduled--;
        if (this.host.active && this.host.isCurrent(p)) this.enqueue(p);
        else this.discard(p);
        this.host.emitStatus();
      }, delay);
      this.retryTimers.add(t);
    } else {
      removePending(p);
      this.failed.add(p);
    }
    this.host.emitStatus();
  }

  private failResult(p: Paragraph, message: string): void {
    this.lastError = message;
    this.lastErrorRetryable = false;
    this.failed.add(p);
    this.attempts.delete(p);
    this.host.emitStatus();
  }

  private applyResult(p: Paragraph, tr: string): void {
    if (!this.host.active) return;
    if (!p.anchor.isConnected || !this.host.isCurrent(p)) {
      this.discard(p);
      return;
    }
    removePending(p);
    let nodes: Node[];
    try {
      nodes = restore(tr, p.tokens);
    } catch (error) {
      this.failResult(p, `Could not restore translation: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!nodes.length) {
      this.failResult(p, 'Translation service returned no readable content.');
      return;
    }
    // Skip redundant bilingual echoes when proper nouns / versions translate identically (e.g. "jQuery 4.1.0")
    const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
    const outText = norm(nodes.map((n) => n.textContent ?? '').join(''));
    const srcText = norm(p.nodes.map((n) => n.textContent ?? '').join(''));
    if (!outText || outText === srcText) {
      this.failed.delete(p);
      this.attempts.delete(p);
      return;
    }
    try {
      renderTranslation(p, nodes, this.host.settings.targetLang, this.host.base.blockSel, this.host.base.inlineSel);
    } catch (error) {
      removeWrapper(p);
      this.failResult(p, `Could not display translation: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.host.wrappers.add(p);
    this.failed.delete(p);
    this.attempts.delete(p);
  }

  /**
   * Coalesce DOM writes into animation frames. Inserting many translations one by one forces a
   * layout per unit and makes the page crawl; batching also lets us measure how far the content
   * moved and correct the scroll position once per frame.
   */
  private scheduleRender(p: Paragraph, tr: string): void {
    this.renderQueue.set(p, tr);
    this.scheduleRenderFlush();
  }

  private flushRenders(): void {
    if (!this.host.active) {
      this.renderQueue.clear();
      return;
    }
    const chunk: [Paragraph, string][] = [];
    for (const entry of this.renderQueue) {
      chunk.push(entry);
      if (chunk.length >= RENDER_CHUNK) break;
    }
    for (const [p] of chunk) this.renderQueue.delete(p);
    const pend = this.takePendings();

    // Sample the anchor BEFORE any write: the synchronous skeleton reservation and the async
    // translation settle must be compensated together in this frame, else the reservation
    // itself becomes an uncorrected reader jump.
    const anchor = captureScrollAnchor([...chunk.map(([p]) => p), ...pend]);
    // Read before the writes: restoring + inserting invalidates layout anyway
    this.renderPendings(pend);
    for (const [p, tr] of chunk) this.applyResult(p, tr);
    if (anchor) restoreScrollAnchor(anchor);
    if (this.renderQueue.size || this.pendingQueue.size) this.scheduleRenderFlush();
  }

  private scheduleRenderFlush(): void {
    if (this.frameCancel) return;
    const run = () => {
      this.frameCancel = null;
      this.flushRenders();
    };
    // rAF is paused in background tabs; fall back to a timer so popup-triggered runs still render
    if (document.hidden) {
      const t = setTimeout(run, 16);
      this.frameCancel = () => clearTimeout(t);
    } else {
      const id = requestAnimationFrame(run);
      this.frameCancel = () => cancelAnimationFrame(id);
    }
  }
}
