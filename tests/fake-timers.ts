type TimerHandler = (...args: unknown[]) => void;

export interface FakeTimers {
  now: number;
  setTimeout: (handler: TimerHandler, delay?: number, ...args: unknown[]) => number;
  advance(ms: number): void;
  pending(): number;
  restore(): void;
}

/** Deterministic setTimeout/clearTimeout/Date.now replacement for retry/backoff and persistence tests. */
export function installFakeTimers(start = 1_700_000_000_000): FakeTimers {
  const g = globalThis as Record<string, unknown>;
  const originalSetTimeout = g.setTimeout;
  const originalClearTimeout = g.clearTimeout;
  const originalNow = Date.now;
  let nextId = 1;
  let now = start;
  const timers = new Map<number, { at: number; handler: TimerHandler; args: unknown[] }>();

  const fakeSetTimeout = (handler: TimerHandler, delay = 0, ...args: unknown[]): number => {
    const id = nextId++;
    timers.set(id, { at: now + Math.max(0, Number(delay) || 0), handler, args });
    return id;
  };
  const fakeClearTimeout = (id?: number): void => {
    if (typeof id === 'number') timers.delete(id);
  };

  g.setTimeout = fakeSetTimeout;
  g.clearTimeout = fakeClearTimeout;
  Date.now = () => now;

  return {
    get now() {
      return now;
    },
    setTimeout: fakeSetTimeout,
    advance(ms: number) {
      const target = now + Math.max(0, ms);
      let guard = 0;
      while (guard++ < 100000) {
        let nextIdFound = -1;
        let nextEntry: { at: number; handler: TimerHandler; args: unknown[] } | null = null;
        for (const [id, entry] of timers) {
          if (entry.at <= target && (!nextEntry || entry.at < nextEntry.at)) {
            nextEntry = entry;
            nextIdFound = id;
          }
        }
        if (!nextEntry) break;
        timers.delete(nextIdFound);
        now = nextEntry.at;
        nextEntry.handler(...nextEntry.args);
      }
      now = target;
    },
    pending() {
      return timers.size;
    },
    restore() {
      g.setTimeout = originalSetTimeout;
      g.clearTimeout = originalClearTimeout;
      Date.now = originalNow;
    },
  };
}
