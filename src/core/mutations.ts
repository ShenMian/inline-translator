/** What the rescan scheduler needs from the engine. */
export interface MutationsHost {
  readonly active: boolean;
  rescan(containers: Set<Element>): void;
}

/** Debounce before a batch of mutated containers is rescanned. */
const RESCAN_DEBOUNCE = 150;
/** Streaming AI / typewriter text: ≥3 growing updates inside this window means "still typing". */
const STREAM_WINDOW_MS = 1200;
/** How long a streaming container must stay quiet before its settled text is rescanned. */
const STREAM_SETTLE_MS = 700;
/** Ticking countdown / live badge: ≥4 mutations inside this window with ~constant length. */
const TICKER_WINDOW_MS = 2000;
/** Cap display:none reveal observations so huge tables/menus stay featherweight. */
const MAX_HIDDEN_WATCH = 1500;

/** Rescan scheduling: filters streaming/ticking noise, debounces the rest, and re-arms hidden
 *  containers when they become visible. */
export class Mutations {
  private hiddenRo: ResizeObserver | null = null;
  private observedHidden = new Set<Element>();
  private dirty = new Set<Element>();
  private dirtyTimer: ReturnType<typeof setTimeout> | null = null;
  private mutStats = new WeakMap<Element, { times: number[]; lastLen: number }>();
  private streamTimers = new Map<Element, ReturnType<typeof setTimeout>>();
  private host: MutationsHost;

  constructor(host: MutationsHost) {
    this.host = host;
  }

  start(): void {
    if (typeof ResizeObserver === 'function') {
      this.hiddenRo = new ResizeObserver((entries) => {
        const revealed = new Set<Element>();
        for (const e of entries) {
          const r = e.contentRect;
          if (r.width > 0 || r.height > 0 || e.target.getClientRects().length > 0) {
            this.hiddenRo?.unobserve(e.target);
            this.observedHidden.delete(e.target as Element);
            revealed.add(e.target as Element);
          }
        }
        if (revealed.size) this.scheduleRescan(revealed);
      });
    }
  }

  stop(): void {
    this.hiddenRo?.disconnect();
    this.hiddenRo = null;
    this.observedHidden.clear();
    for (const t of this.streamTimers.values()) clearTimeout(t);
    this.streamTimers.clear();
    this.dirty.clear();
    if (this.dirtyTimer) clearTimeout(this.dirtyTimer);
    this.dirtyTimer = null;
  }

  watchHidden(el: Element): void {
    if (!this.hiddenRo || el.ownerDocument !== document) return;
    if (this.observedHidden.has(el) || this.observedHidden.size >= MAX_HIDDEN_WATCH) return;
    this.observedHidden.add(el);
    this.hiddenRo.observe(el);
  }

  /** Measure own text length excluding our injected translation wrappers. */
  private sourceTextLen(el: Element): number {
    let total = (el.textContent ?? '').length;
    for (const w of el.querySelectorAll('.ilt-t')) total -= (w.textContent ?? '').length;
    return Math.max(0, total);
  }

  /** Filter streaming typewriter updates and ticking clocks/counters before scheduling rescans. */
  onMutations(containers: Set<Element>, textMutated: Set<Element>): void {
    const now = Date.now();
    const ready = new Set<Element>();
    for (const el of containers) {
      if (!textMutated.has(el)) {
        if (!this.mutStats.has(el)) {
          this.mutStats.set(el, { times: [now], lastLen: this.sourceTextLen(el) });
        }
        ready.add(el);
        continue;
      }
      const len = this.sourceTextLen(el);
      const prev = this.mutStats.get(el);
      const times = prev ? prev.times.filter((t) => now - t <= TICKER_WINDOW_MS) : [];
      const prevLen = prev?.lastLen ?? len;
      times.push(now);
      this.mutStats.set(el, { times, lastLen: len });

      // Ticking short countdown / live badge (≥4 mutations in 2s with ~constant short length): skip churn
      if (times.length >= 4 && len <= 20 && Math.abs(len - prevLen) <= 3) {
        this.dirty.delete(el);
        continue;
      }
      // Streaming AI / typewriter text (≥3 rapid growing updates in 1.2s): hold off until quiet
      const recent = times.filter((t) => now - t <= STREAM_WINDOW_MS).length;
      if (recent >= 3 && len > prevLen) {
        this.dirty.delete(el);
        const old = this.streamTimers.get(el);
        if (old) clearTimeout(old);
        this.streamTimers.set(
          el,
          setTimeout(() => {
            this.streamTimers.delete(el);
            if (this.host.active && el.isConnected) this.host.rescan(new Set([el]));
          }, STREAM_SETTLE_MS),
        );
        continue;
      }
      ready.add(el);
    }
    if (ready.size) this.scheduleRescan(ready);
  }

  scheduleRescan(containers: Set<Element>): void {
    for (const c of containers) this.dirty.add(c);
    if (this.dirtyTimer) return;
    this.dirtyTimer = setTimeout(() => {
      this.dirtyTimer = null;
      const task = () => {
        const set = new Set(this.dirty);
        this.dirty.clear();
        this.host.rescan(set);
      };
      if (typeof requestIdleCallback === 'function') requestIdleCallback(task, { timeout: 500 });
      else setTimeout(task, 0);
    }, RESCAN_DEBOUNCE);
  }
}
