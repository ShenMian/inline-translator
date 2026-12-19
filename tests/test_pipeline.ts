// Unit checks for the translation pipeline: batching, cache, dedupe, retries and failures.
import { createSuite, drainMicrotasks } from './helpers.ts';
import { setupDom, resetBody, patchDomPurify } from './dom.ts';
import { installChromeStorage } from './fake-storage.ts';
import { installFakeTimers } from './fake-timers.ts';
import type { PipelineHost, PipelineStatus } from '../src/core/pipeline.ts';
import type { Settings } from '../src/lib/settings.ts';
import type { Paragraph } from '../src/core/types.ts';
import type { TranslateService } from '../src/services/types.ts';

installChromeStorage();
const { document } = setupDom();
await patchDomPurify();
const { Pipeline } = await import('../src/core/pipeline.ts');
const cache = await import('../src/lib/cache.ts');
const { ServiceError } = await import('../src/services/types.ts');

const { check, eq, deepEq, finish } = createSuite('pipeline');
const warnings: string[] = [];
console.warn = (...args: unknown[]) => {
  warnings.push(args.map((a) => String(a)).join(' '));
};

// Deterministic animation frames for render coalescing.
const rafCallbacks = new Map<number, FrameRequestCallback>();
let rafSeq = 0;
const g = globalThis as unknown as {
  requestAnimationFrame: (cb: FrameRequestCallback) => number;
  cancelAnimationFrame: (id: number) => void;
};
g.requestAnimationFrame = (cb) => {
  const id = ++rafSeq;
  rafCallbacks.set(id, cb);
  return id;
};
g.cancelAnimationFrame = (id) => {
  rafCallbacks.delete(id);
};

function flushRaf(): void {
  let guard = 0;
  while (rafCallbacks.size && guard++ < 100) {
    const batch = [...rafCallbacks.values()];
    rafCallbacks.clear();
    for (const cb of batch) cb(0);
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await drainMicrotasks(60);
    flushRaf();
  }
  await drainMicrotasks(30);
}

function makeSettings(): Settings {
  return {
    targetLang: 'zh-CN',
    service: 'google',
    auto: false,
    autoSites: {},
    openai: { baseUrl: 'https://api.test/v1', apiKey: '', model: 'm' },
    style: 'none',
    pending: 'ring',
    floating: false,
    customRules: [],
  };
}

type ServiceCall = { texts: string[]; to: string; signal?: AbortSignal };

class FakeHost implements PipelineHost {
  active = true;
  settings = makeSettings();
  service: TranslateService;
  base = { blockSel: '', inlineSel: '' };
  wrappers = new Set<Paragraph>();
  calls: ServiceCall[] = [];
  emitCount = 0;
  dropped: Paragraph[] = [];
  current: Set<Paragraph> | null = null;
  private handler: (texts: string[], to: string, signal?: AbortSignal, call?: number) => Promise<string[]> | string[];

  constructor(
    handler: (texts: string[], to: string, signal?: AbortSignal, call?: number) => Promise<string[]> | string[],
    serviceId = 'test-service',
  ) {
    this.handler = handler;
    this.service = {
      id: serviceId,
      translate: async (texts, to, signal) => {
        this.calls.push({ texts: [...texts], to, signal });
        return this.handler(texts, to, signal, this.calls.length);
      },
    };
  }

  isCurrent(p: Paragraph): boolean {
    return this.current ? this.current.has(p) : true;
  }

  drop(p: Paragraph): void {
    this.dropped.push(p);
  }

  emitStatus(): void {
    this.emitCount++;
  }
}

let seq = 0;
function paragraphWithText(text: string): Paragraph {
  const root = document.createElement('p');
  root.id = `dup${++seq}`;
  const node = document.createTextNode(text);
  root.appendChild(node);
  document.body.appendChild(root);
  return {
    root,
    nodes: [node],
    anchor: node,
    text,
    rich: text,
    tokens: [],
    hash: `h${seq}`,
  };
}

function paragraph(label = 'Pipeline sentence'): Paragraph {
  return paragraphWithText(`${label} number ${++seq}.`);
}

function statusOf(pipeline: InstanceType<typeof Pipeline>): PipelineStatus {
  return pipeline.status();
}

// Single enqueue debounces, calls service and renders the translation.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  const host = new FakeHost(async (texts) => texts.map((t) => `译:${t}`));
  const pipeline = new Pipeline(host);
  const p = paragraph();
  deepEq('fresh pipeline status is idle', statusOf(pipeline), { busy: false, failed: 0, error: '', errorRetryable: true });
  pipeline.enqueue(p);
  eq('enqueue does not flush before the debounce delay', host.calls.length, 0);
  eq('enqueue shows a pending indicator with ring mode', p.pending?.isConnected, true);
  check('enqueue registers the paragraph wrapper', host.wrappers.has(p));
  eq('queue makes status busy', statusOf(pipeline).busy, true);
  timers.advance(299);
  eq('debounce has not fired at 299ms', host.calls.length, 0);
  timers.advance(1);
  await settle();
  eq('debounce fires at 300ms with one request', host.calls.length, 1);
  deepEq('request contains the paragraph rich text', host.calls[0]?.texts, [p.rich]);
  eq('request uses target language from settings', host.calls[0]?.to, 'zh-CN');
  check('request receives a non-aborted AbortSignal', host.calls[0]?.signal instanceof AbortSignal && host.calls[0]?.signal?.aborted === false);
  check('translation wrapper is inserted into DOM', p.wrapper?.isConnected === true);
  eq('wrapper contains the translated text', p.wrapper?.textContent, `译:${p.text}`);
  eq('pending indicator is removed after success', p.pending, undefined);
  deepEq('successful pipeline returns to idle status', statusOf(pipeline), { busy: false, failed: 0, error: '', errorRetryable: true });
  timers.restore();
}

// A batch of eight paragraphs flushes immediately in a single request.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  const host = new FakeHost(async (texts) => texts.map((t) => `译:${t}`));
  const pipeline = new Pipeline(host);
  const ps = Array.from({ length: 8 }, () => paragraph());
  for (const p of ps) pipeline.enqueue(p);
  eq('eight queued paragraphs flush without waiting for the timer', host.calls.length, 1);
  deepEq('batch request preserves paragraph order', host.calls[0]?.texts, ps.map((p) => p.rich));
  await settle();
  check('all eight paragraphs render wrappers', ps.every((p) => p.wrapper?.isConnected === true));
  eq('batch completes with one request', host.calls.length, 1);
  check('batch success clears busy and failed state', !statusOf(pipeline).busy && statusOf(pipeline).failed === 0);
  timers.restore();
}

// Batch overflow by chars splits into multiple requests.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  const host = new FakeHost(async (texts) => texts.map((t) => `译:${t.slice(0, 4)}`));
  const pipeline = new Pipeline(host);
  const longOne = paragraph(`${'a'.repeat(1495)} one`);
  const longTwo = paragraph(`${'b'.repeat(1495)} two`);
  const longThree = paragraph(`${'c'.repeat(1495)} three`);
  pipeline.enqueue(longOne);
  pipeline.enqueue(longTwo);
  pipeline.enqueue(longThree);
  check('char budget splits one flush into two batches', host.calls.length === 2, `calls=${host.calls.length}`);
  deepEq('batch sizes respect the 3500-char budget', host.calls.map((c) => c.texts.length), [2, 1]);
  await settle();
  check('paragraphs split across batches all render', [longOne, longTwo, longThree].every((p) => p.wrapper?.isConnected === true));
  timers.restore();
}

// Cache hits bypass the service and render without a pending indicator.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  const host = new FakeHost(async () => {
    throw new Error('should not call service on cache hit');
  });
  const pipeline = new Pipeline(host);
  const p = paragraph('Cached sentence');
  cache.cacheSet(cache.cacheKey(host.service.id, host.settings.targetLang, p.rich), '缓存翻译');
  pipeline.enqueue(p);
  eq('cached paragraph does not call the service', host.calls.length, 0);
  eq('cached paragraph does not show pending indicator', p.pending, undefined);
  await settle();
  eq('cached translation is rendered from cache', p.wrapper?.textContent, '缓存翻译');
  check('cached wrapper is connected', p.wrapper?.isConnected === true);
  eq('cached paragraph enters wrappers set', host.wrappers.has(p), true);
  timers.restore();
}

// Duplicates inside one batch are collapsed into a single request entry.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  const host = new FakeHost(async (texts) => texts.map((t) => `批量译:${t}`));
  const pipeline = new Pipeline(host);
  const p1 = paragraphWithText('Duplicate batch sentence for dedupe.');
  const p2 = paragraphWithText('Duplicate batch sentence for dedupe.');
  eq('duplicate source rich texts are distinct paragraphs with same rich', p1.rich, p2.rich);
  pipeline.enqueue(p1);
  pipeline.enqueue(p2);
  timers.advance(300);
  await settle();
  eq('duplicate paragraphs in one batch send one text entry', host.calls[0]?.texts.length, 1);
  deepEq('deduped batch sends the shared rich text once', host.calls[0]?.texts, [p1.rich]);
  check('both duplicate paragraphs render the same translation', p1.wrapper?.textContent === `批量译:${p1.rich}` && p2.wrapper?.textContent === `批量译:${p1.rich}`);
  timers.restore();
}

// A duplicate arriving while the key is in flight joins the waiter set.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  let resolveCall!: (v: string[]) => void;
  const host = new FakeHost(
    () =>
      new Promise<string[]>((resolve) => {
        resolveCall = resolve;
      }),
  );
  const pipeline = new Pipeline(host);
  const p1 = paragraphWithText('Inflight duplicate sentence for waiters.');
  const p2 = paragraphWithText('Inflight duplicate sentence for waiters.');
  pipeline.enqueue(p1);
  timers.advance(300);
  await drainMicrotasks();
  eq('first in-flight request has been sent', host.calls.length, 1);
  pipeline.enqueue(p2);
  eq('second duplicate joins the in-flight waiter without a new call', host.calls.length, 1);
  check('waiting duplicate shows pending state', p2.pending !== undefined);
  resolveCall(['共享译文']);
  await settle();
  check('both original and waiter render the shared result', p1.wrapper?.textContent === '共享译文' && p2.wrapper?.textContent === '共享译文');
  eq('shared result still used a single service call', host.calls.length, 1);
  timers.restore();
}

// Retryable failure is retried with base backoff, then succeeds.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  let attempts = 0;
  const host = new FakeHost(async (texts) => {
    attempts++;
    if (attempts === 1) throw new ServiceError('temporary outage', true);
    return texts.map((t) => `重试译:${t}`);
  });
  const pipeline = new Pipeline(host);
  const p = paragraph('Retry sentence');
  pipeline.enqueue(p);
  timers.advance(300);
  await settle();
  eq('first attempt hit the service', attempts, 1);
  eq('retryable failure increments error status without failing item', statusOf(pipeline).failed, 0);
  eq('retryable failure keeps pipeline busy while retry is scheduled', statusOf(pipeline).busy, true);
  eq('error message records the service error', statusOf(pipeline).error, 'temporary outage');
  eq('retryable failure keeps pending indicator alive', p.pending !== undefined, true);
  eq('no wrapper rendered before retry succeeds', p.wrapper, undefined);
  timers.advance(1199);
  eq('retry wait is not shortened below backoff', attempts, 1);
  timers.advance(1);
  timers.advance(300);
  await settle();
  eq('retry executes after backoff and succeeds', attempts, 2);
  eq('retry result renders wrapper', p.wrapper?.textContent, `重试译:${p.text}`);
  check('retry success returns pipeline to idle without failures', !statusOf(pipeline).busy && statusOf(pipeline).failed === 0);
  timers.restore();
}

// Retry-After longer than exponential backoff is honored.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  let attempts = 0;
  const host = new FakeHost(async (texts) => {
    attempts++;
    if (attempts === 1) throw new ServiceError('slow down', true, 5000);
    return texts.map((t) => `冷却译:${t}`);
  });
  const pipeline = new Pipeline(host);
  const p = paragraph('Retry-After sentence');
  pipeline.enqueue(p);
  timers.advance(300);
  await settle();
  timers.advance(4999);
  eq('Retry-After longer than base backoff delays retry', attempts, 1);
  timers.advance(1);
  timers.advance(300);
  await settle();
  eq('retry runs after Retry-After delay', attempts, 2);
  eq('Retry-After retry renders translation', p.wrapper?.textContent, `冷却译:${p.text}`);
  timers.restore();
}

// Three failed attempts mark the paragraph failed; manual retry recovers it.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  let attempts = 0;
  const host = new FakeHost(async (texts) => {
    attempts++;
    if (attempts <= 3) throw new ServiceError('still down', true);
    return texts.map((t) => `手动译:${t}`);
  });
  const pipeline = new Pipeline(host);
  const p = paragraph('Manual retry sentence');
  pipeline.enqueue(p);
  timers.advance(300);
  await settle();
  timers.advance(1200);
  timers.advance(300);
  await settle();
  timers.advance(2400);
  timers.advance(300);
  await settle();
  eq('automatic retries stop after three attempts', attempts, 3);
  eq('exhausted paragraph is counted as failed', statusOf(pipeline).failed, 1);
  eq('exhausted paragraph removes pending indicator', p.pending, undefined);
  eq('exhausted paragraph has no wrapper', p.wrapper, undefined);
  eq('exhausted retryable failure reports retryable error', statusOf(pipeline).errorRetryable, true);
  timers.advance(10_000);
  eq('no further automatic retries after exhaustion', attempts, 3);
  pipeline.retryFailed();
  eq('manual retry clears failed count', statusOf(pipeline).failed, 0);
  eq('manual retry clears last error', statusOf(pipeline).error, '');
  timers.advance(300);
  await settle();
  eq('manual retry re-enqueues and succeeds', attempts, 4);
  eq('manual retry renders wrapper', p.wrapper?.textContent, `手动译:${p.text}`);
  check('manual retry returns to idle status', !statusOf(pipeline).busy && statusOf(pipeline).failed === 0);
  timers.restore();
}

// Non-retryable service error fails immediately and is not retried.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  let attempts = 0;
  const host = new FakeHost(async () => {
    attempts++;
    throw new ServiceError('invalid api key', false);
  });
  const pipeline = new Pipeline(host);
  const p = paragraph('Fatal error sentence');
  pipeline.enqueue(p);
  timers.advance(300);
  await settle();
  eq('non-retryable error is attempted once', attempts, 1);
  eq('non-retryable error marks item failed', statusOf(pipeline).failed, 1);
  eq('non-retryable error reports non-retryable flag', statusOf(pipeline).errorRetryable, false);
  eq('non-retryable error message is preserved', statusOf(pipeline).error, 'invalid api key');
  eq('non-retryable failure removes pending indicator', p.pending, undefined);
  timers.advance(5000);
  eq('non-retryable error never retries later', attempts, 1);
  timers.restore();
}

// Empty result from one batch slot retries only that paragraph.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  const host = new FakeHost(async (texts, _to, _signal, call) => {
    if (call === 1) return [`译:${texts[0]}`, ''];
    return texts.map((t) => `重译:${t}`);
  });
  const pipeline = new Pipeline(host);
  const p1 = paragraph('Empty slot first');
  const p2 = paragraph('Empty slot second');
  pipeline.enqueue(p1);
  pipeline.enqueue(p2);
  timers.advance(300);
  await settle();
  eq('batch with empty slot sends initial request', host.calls.length, 1);
  eq('empty slot sets retryable error message', statusOf(pipeline).error, 'Translation service returned an empty result.');
  check('healthy sibling renders immediately', p1.wrapper?.textContent === `译:${p1.text}`);
  eq('empty-slot paragraph has no wrapper yet', p2.wrapper, undefined);
  check('empty-slot paragraph keeps pending indicator for retry', p2.pending !== undefined);
  timers.advance(1200);
  timers.advance(300);
  await settle();
  eq('only failed paragraph is retried alone', host.calls[1]?.texts.length, 1);
  deepEq('retry request contains the failed paragraph text', host.calls[1]?.texts, [p2.rich]);
  eq('retried empty slot renders translation', p2.wrapper?.textContent, `重译:${p2.text}`);
  eq('empty-slot retry clears failure count', statusOf(pipeline).failed, 0);
  timers.restore();
}

// Short service response retries the unaddressed tail.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  const host = new FakeHost(async (texts, _to, _signal, call) => {
    if (call === 1) return [];
    return texts.map((t) => `补译:${t}`);
  });
  const pipeline = new Pipeline(host);
  const p1 = paragraph('Short response first');
  const p2 = paragraph('Short response second');
  pipeline.enqueue(p1);
  pipeline.enqueue(p2);
  timers.advance(300);
  await settle();
  eq('short response reports fewer-results error', statusOf(pipeline).error, 'Translation service returned fewer results than requested.');
  eq('short response marks no permanent failure', statusOf(pipeline).failed, 0);
  timers.advance(1200);
  timers.advance(300);
  await settle();
  eq('short response tail retried in one request', host.calls[1]?.texts.length, 2);
  check('short response retry renders both paragraphs', p1.wrapper?.textContent === `补译:${p1.text}` && p2.wrapper?.textContent === `补译:${p2.text}`);
  timers.restore();
}

// Unreadable result fails non-retryably.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  let attempts = 0;
  const host = new FakeHost(async () => {
    attempts++;
    return ['   '];
  });
  const pipeline = new Pipeline(host);
  const p = paragraph('Unreadable result sentence');
  pipeline.enqueue(p);
  timers.advance(300);
  await settle();
  eq('whitespace-only translation restorer yields no content', p.wrapper, undefined);
  eq('empty readable content marks failure', statusOf(pipeline).failed, 1);
  eq('empty readable content error is non-retryable', statusOf(pipeline).errorRetryable, false);
  eq('empty readable content error message', statusOf(pipeline).error, 'Translation service returned no readable content.');
  timers.advance(5000);
  eq('unreadable result is not retried', attempts, 1);
  timers.restore();
}

// Identical source/translation echo is skipped without error.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  const host = new FakeHost(async (texts) => texts);
  const pipeline = new Pipeline(host);
  const p = paragraph('Echo sentence');
  pipeline.enqueue(p);
  timers.advance(300);
  await settle();
  eq('identical echo renders no wrapper', p.wrapper, undefined);
  eq('identical echo leaves no failure count', statusOf(pipeline).failed, 0);
  eq('identical echo removes pending indicator', p.pending, undefined);
  timers.restore();
}

// Stop aborts in-flight requests and suppresses post-stop rendering.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  let resolveCall!: (v: string[]) => void;
  let capturedSignal: AbortSignal | undefined;
  const host = new FakeHost(
    (_texts, _to, signal) =>
      new Promise<string[]>((resolve) => {
        capturedSignal = signal;
        resolveCall = resolve;
      }),
  );
  const pipeline = new Pipeline(host);
  const p = paragraph('Abort sentence');
  pipeline.enqueue(p);
  timers.advance(300);
  await drainMicrotasks();
  eq('request started before abort', host.calls.length, 1);
  check('request signal is initially active', capturedSignal instanceof AbortSignal && !capturedSignal.aborted);
  host.active = false;
  pipeline.stop();
  check('stop aborts in-flight request signal', capturedSignal?.aborted === true);
  resolveCall(['应被丢弃']);
  await settle();
  eq('aborted request result is not rendered', p.wrapper, undefined);
  check('status after abort settles is not busy', !statusOf(pipeline).busy);
  eq('aborted request does not count as failed', statusOf(pipeline).failed, 0);
  const p2 = paragraph('Inactive enqueue sentence');
  pipeline.enqueue(p2);
  eq('enqueue while inactive is ignored', host.calls.length, 1);
  timers.restore();
}

// Disconnected failed paragraphs are pruned and dropped on manual retry.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  const host = new FakeHost(async () => {
    throw new ServiceError('fatal', false);
  });
  const pipeline = new Pipeline(host);
  const p = paragraph('Prune sentence');
  pipeline.enqueue(p);
  timers.advance(300);
  await settle();
  eq('failed paragraph tracked before pruning', statusOf(pipeline).failed, 1);
  p.root.remove();
  eq('pruneDisconnected reports pruning a disconnected failed paragraph', pipeline.pruneDisconnected(), true);
  eq('pruneDisconnected clears failed count', statusOf(pipeline).failed, 0);
  eq('pruneDisconnected returns false when nothing to prune', pipeline.pruneDisconnected(), false);

  const p2 = paragraph('Retry disconnected sentence');
  pipeline.enqueue(p2);
  timers.advance(300);
  await settle();
  eq('second failed paragraph tracked', statusOf(pipeline).failed, 1);
  p2.root.remove();
  pipeline.retryFailed();
  eq('retryFailed clears failed state for disconnected paragraph', statusOf(pipeline).failed, 0);
  check('retryFailed drops disconnected paragraph via host', host.dropped.includes(p2));
  timers.restore();
}

// isCurrent filters stale paragraphs on enqueue and on result application.
{
  resetBody(document, '');
  const timers = installFakeTimers();
  const host = new FakeHost(async (texts) => texts.map((t) => `当前译:${t}`));
  host.current = new Set();
  const pipeline = new Pipeline(host);
  const stale = paragraph('Not current sentence');
  pipeline.enqueue(stale);
  eq('stale paragraph is not enqueued', host.calls.length, 0);
  eq('stale paragraph gets no pending indicator', stale.pending, undefined);
  const current = paragraph('Current sentence');
  host.current = new Set([current]);
  pipeline.enqueue(current);
  timers.advance(300);
  await drainMicrotasks();
  eq('current paragraph sends a request', host.calls.length, 1);
  host.current = new Set();
  await settle();
  check('paragraph that became stale is dropped', host.dropped.includes(current));
  eq('stale result is not rendered', current.wrapper, undefined);
  eq('stale result does not count as failed', statusOf(pipeline).failed, 0);
  timers.restore();
}

finish();
