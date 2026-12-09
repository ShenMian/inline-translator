export interface TranslateService {
  id: string;
  /** Batch translate; inputs and outputs correspond by index. Input may contain <tN> pseudo tags and {{N}} placeholders. */
  translate(texts: string[], to: string, signal?: AbortSignal): Promise<string[]>;
}

export class ServiceError extends Error {
  retryable: boolean;
  /** Server-requested cooldown (Retry-After), honored by the engine's retry backoff. */
  retryAfterMs?: number;

  constructor(message: string, retryable = false, retryAfterMs?: number) {
    super(message);
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A response whose shape cannot be trusted (wrong item count). Retryable, and worth splitting the
 *  batch over: the rest of the units usually come back fine on their own. */
export class ShapeError extends ServiceError {
  constructor(message: string) {
    super(message, true);
  }
}

/** Keep bisection in check: batches are ≤8 units, so three levels isolate a bad item without a request storm. */
const MAX_SPLIT_DEPTH = 3;

/**
 * A malformed or truncated batch currently fails whole and would be retried unchanged. Splitting on
 * shape errors narrows the blast radius: one awkward unit (or a truncated tail) no longer costs its
 * siblings their translations. Halves settle independently, and a failed half becomes an empty slot
 * the engine retries on its own. Anything else (service errors, aborts) propagates untouched.
 */
export async function splitOnShapeError(
  ask: (list: string[]) => Promise<string[]>,
  list: string[],
  signal: AbortSignal | undefined,
  depth = 0,
): Promise<string[]> {
  try {
    return await ask(list);
  } catch (e) {
    if (!(e instanceof ShapeError) || list.length <= 1 || depth >= MAX_SPLIT_DEPTH || signal?.aborted) throw e;
    const mid = Math.ceil(list.length / 2);
    const [left, right] = await Promise.allSettled([
      splitOnShapeError(ask, list.slice(0, mid), signal, depth + 1),
      splitOnShapeError(ask, list.slice(mid), signal, depth + 1),
    ]);
    if (left.status === 'rejected' && right.status === 'rejected') throw left.reason;
    const out = new Array<string>(list.length).fill('');
    if (left.status === 'fulfilled') left.value.forEach((v, i) => (out[i] = v));
    if (right.status === 'fulfilled') right.value.forEach((v, i) => (out[mid + i] = v));
    return out;
  }
}

/** Transient failures worth retrying: rate limit (429), server error (5xx), or network failure (0). */
export function retryableStatus(status: number): boolean {
  return status === 429 || status >= 500 || status === 0;
}

/** Parse a Retry-After header (delta-seconds or HTTP-date) into milliseconds. */
export function parseRetryAfter(header?: string | null): number | undefined {
  if (!header) return undefined;
  const secs = Number(header);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}