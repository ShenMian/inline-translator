// Unit checks for the LRU translation cache: TTL, budgets, persistence and cross-tab sync.
import { createSuite, drainMicrotasks, freshImport } from './helpers.ts';
import { installChromeStorage } from './fake-storage.ts';
import { installFakeTimers } from './fake-timers.ts';

const storage = installChromeStorage();
const { check, eq, deepEq, finish } = createSuite('cache');

const TTL = 7 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 4 * 1024 * 1024;
type CacheModule = typeof import('../src/lib/cache.ts');
let caseId = 0;
function freshCache(): Promise<CacheModule> {
  caseId++;
  return freshImport<CacheModule>(`../src/lib/cache.ts?case=${caseId}`);
}

// cacheKey and in-memory semantics
{
  const cache = await freshCache();
  eq('cacheKey joins service, target language and text', cache.cacheKey('google', 'zh-CN', 'Hello world'), 'google|zh-CN|Hello world');
  eq('cacheKey keeps separators inside the text intact', cache.cacheKey('openai:url:m', 'en', 'a|b|c'), 'openai:url:m|en|a|b|c');
  eq('cacheKey handles unicode and empty text', cache.cacheKey('edge', 'ja', '你好'), 'edge|ja|你好');

  const timers = installFakeTimers();
  eq('cacheGet returns undefined for a missing key', cache.cacheGet('missing'), undefined);
  cache.cacheSet('key', 'value');
  eq('cacheGet returns a stored value', cache.cacheGet('key'), 'value');
  cache.cacheSet('empty', '');
  eq('cacheGet preserves empty string values', cache.cacheGet('empty'), '');
  cache.cacheSet('key', 'updated');
  eq('cacheSet overwrites an existing value', cache.cacheGet('key'), 'updated');
  timers.restore();
}
{
  // TTL expiry and exact boundary
  const timers = installFakeTimers();
  const cache = await freshCache();
  cache.cacheSet('life', 'fresh');
  eq('cache value is visible immediately', cache.cacheGet('life'), 'fresh');
  timers.advance(TTL - 1);
  eq('cache value is valid just before TTL expiry', cache.cacheGet('life'), 'fresh');
  timers.advance(2);
  eq('cache value expires after TTL', cache.cacheGet('life'), undefined);
  eq('expired cache entry stays gone', cache.cacheGet('life'), undefined);

  cache.cacheSet('edge', 'still-valid');
  timers.advance(TTL);
  eq('cache entry at exactly TTL is still valid', cache.cacheGet('edge'), 'still-valid');
  timers.advance(1);
  eq('cache entry expires one millisecond after TTL', cache.cacheGet('edge'), undefined);
  timers.restore();
}
{
  // LRU eviction by count
  const timers = installFakeTimers();
  const cache = await freshCache();
  for (let i = 0; i < 3000; i++) cache.cacheSet(`k${i}`, `v${i}`);
  eq('cache holds up to 3000 entries', cache.cacheGet('k0'), 'v0');
  eq('oldest entries are still present before overflow', cache.cacheGet('k2999'), 'v2999');
  eq('cacheGet refreshes LRU recency for k0', cache.cacheGet('k0'), 'v0');
  cache.cacheSet('k3000', 'v3000');
  eq('overflow evicts the least-recently-used entry', cache.cacheGet('k1'), undefined);
  eq('refreshed entry survives eviction', cache.cacheGet('k0'), 'v0');
  eq('next-oldest entry survives when only one is evicted', cache.cacheGet('k2'), 'v2');
  eq('newly inserted entry is stored', cache.cacheGet('k3000'), 'v3000');
  timers.restore();
}
{
  // Overwriting an existing key also refreshes recency and replaces its value.
  const timers = installFakeTimers();
  const cache = await freshCache();
  for (let i = 0; i < 3000; i++) cache.cacheSet(`k${i}`, `v${i}`);
  cache.cacheSet('k1', 'replaced');
  cache.cacheSet('k3000', 'v3000');
  eq('overwriting an entry refreshes its recency', cache.cacheGet('k1'), 'replaced');
  eq('oldest untouched entry is evicted after overwrite', cache.cacheGet('k0'), undefined);
  timers.restore();
}
{
  // LRU eviction by byte budget
  const timers = installFakeTimers();
  const cache = await freshCache();
  const big = 'x'.repeat(2_500_000);
  cache.cacheSet('a', big);
  cache.cacheSet('b', 'y'.repeat(2_500_000));
  eq('byte budget evicts the oldest large entry', cache.cacheGet('a'), undefined);
  eq('newest large entry remains under the byte budget', cache.cacheGet('b')?.length, 2_500_000);
  cache.cacheSet('c', 'small');
  eq('small entry fits alongside large entry', cache.cacheGet('c'), 'small');
  eq('large entry survives adding small entry', cache.cacheGet('b')?.length, 2_500_000);
  cache.cacheSet('b', 'tiny');
  eq('overwriting large value with small frees budget without evicting siblings', cache.cacheGet('c'), 'small');
  eq('overwritten large value is replaced', cache.cacheGet('b'), 'tiny');
  timers.restore();
}
{
  const timers = installFakeTimers();
  const cache = await freshCache();
  cache.cacheSet('huge', 'h'.repeat(MAX_BYTES + 10));
  eq('entry larger than the whole byte budget is evicted immediately', cache.cacheGet('huge'), undefined);
  timers.restore();
}

// Persistence and cross-tab hydration
{
  const timers = installFakeTimers(1_700_000_000_000);
  const now = timers.now;
  storage.data.cache = {
    legacy: 'legacy-value',
    valid: { v: 'valid-value', t: now - 1000 },
    expired: { v: 'expired-value', t: now - TTL - 1 },
    badValue: { v: 42, t: now },
    badShape: { t: now },
  };
  const pagehideHandlers: (() => void)[] = [];
  const g = globalThis as unknown as { window?: unknown };
  g.window = {
    addEventListener(type: string, fn: () => void) {
      if (type === 'pagehide') pagehideHandlers.push(fn);
    },
  };
  const cache = await freshCache();
  await drainMicrotasks();
  await cache.hydrateCache();
  eq('hydrateCache loads legacy string entries', cache.cacheGet('legacy'), 'legacy-value');
  eq('hydrateCache loads unexpired entries', cache.cacheGet('valid'), 'valid-value');
  eq('hydrateCache ignores expired entries', cache.cacheGet('expired'), undefined);
  eq('hydrateCache ignores malformed entry values', cache.cacheGet('badValue'), undefined);
  eq('hydrateCache ignores malformed entry shapes', cache.cacheGet('badShape'), undefined);
  eq('hydrateCache binds one pagehide handler', pagehideHandlers.length, 1);
  await cache.hydrateCache();
  eq('hydrateCache is idempotent for listeners', pagehideHandlers.length, 1);

  cache.cacheSet('new', 'value');
  timers.advance(799);
  await drainMicrotasks();
  const initialStored = storage.data.cache as Record<string, unknown>;
  check('persistence is debounced before the timer elapses', !('new' in initialStored));
  timers.advance(1);
  await drainMicrotasks();
  const persisted = storage.data.cache as Record<string, { v: string; t: number }>;
  eq('persistence flushes dirty entries after debounce', persisted.new?.v, 'value');
  eq('persistence preserves legacy entry value', persisted.legacy?.v, 'legacy-value');
  eq('persistence preserves valid entry timestamp', persisted.valid?.t, now - 1000);
  check('persistence drops expired entries from storage', !('expired' in persisted));
  check('persistence drops malformed entries from storage', !('badValue' in persisted) && !('badShape' in persisted));

  cache.cacheSet('pagehide', 'flushed');
  pagehideHandlers[0]!();
  await drainMicrotasks();
  const afterPagehide = storage.data.cache as Record<string, { v: string; t: number }>;
  eq('pagehide handler flushes dirty entries immediately', afterPagehide.pagehide?.v, 'flushed');
  eq('pagehide flush preserves earlier persisted entries', afterPagehide.new?.v, 'value');

  storage.emit({
    cache: {
      newValue: {
        new: { v: 'stale-remote', t: now - 5000 },
        remote: { v: 'from-other-tab', t: now },
        'remote-expired': { v: 'gone', t: now - TTL - 10 },
      },
    },
  });
  eq('watch receives a newer remote entry', cache.cacheGet('remote'), 'from-other-tab');
  eq('watch ignores an older remote value for a newer local entry', cache.cacheGet('new'), 'value');
  eq('watch ignores expired remote entries', cache.cacheGet('remote-expired'), undefined);

  storage.emit({
    cache: {
      newValue: {
        new: { v: 'newer-remote', t: now + 10_000 },
      },
    },
  });
  eq('watch accepts a newer remote value over an older local entry', cache.cacheGet('new'), 'newer-remote');

  storage.emit({ cache: { newValue: {} } });
  eq('empty watch payload clears remote entry', cache.cacheGet('remote'), undefined);
  eq('empty watch payload clears existing entries', cache.cacheGet('new'), undefined);
  eq('empty watch payload clears pagehide entry', cache.cacheGet('pagehide'), undefined);

  cache.cacheSet('cancelled', 'value');
  storage.emit({ cache: { newValue: {} } });
  timers.advance(1000);
  await drainMicrotasks();
  check('empty watch payload cancels pending persistence', !('cancelled' in (storage.data.cache as Record<string, unknown>)));
  timers.restore();
}

finish();
