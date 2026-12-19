// Unit checks for the Google adapter: batching, chunking, retries, fallback and isolation.
import { createSuite, expectRejects } from './helpers.ts';
import type { ProxyRequest, ProxyResponse } from '../src/lib/messaging.ts';
import { splitLong } from '../src/services/codec.ts';
import { createGoogle } from '../src/services/google.ts';
import { ServiceError } from '../src/services/types.ts';

const { check, eq, deepEq, finish } = createSuite('google');

type MockReq = ProxyRequest & { signal?: AbortSignal };

function response(ok: boolean, status: number, body: string, extra: Partial<ProxyResponse> = {}): ProxyResponse {
  return { ok, status, body, ...extra };
}

function mockGoogle(handler: (req: MockReq) => ProxyResponse | Promise<ProxyResponse>) {
  const reqs: MockReq[] = [];
  const service = createGoogle(async (req, signal) => {
    const recorded: MockReq = { ...req, signal };
    reqs.push(recorded);
    return handler(recorded);
  });
  return { service, reqs };
}

function formChunks(req: MockReq): string[] {
  if (req.method === 'POST') return new URLSearchParams(req.body ?? '').getAll('q');
  return new URL(req.url).searchParams.getAll('q');
}

function echoChunks(req: MockReq): ProxyResponse {
  const chunks = formChunks(req);
  if (req.method === 'POST') return response(true, 200, JSON.stringify(chunks.map((q) => [`译:${q}`])));
  return response(true, 200, JSON.stringify({ sentences: chunks.map((q) => ({ trans: `GET:${q}` })) }));
}

async function withInstantTimers<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as unknown as { setTimeout: typeof setTimeout };
  const original = g.setTimeout;
  g.setTimeout = ((cb: (...args: unknown[]) => void, _ms?: number, ...args: unknown[]) =>
    original(cb, 0, ...args)) as unknown as typeof setTimeout;
  try {
    return await fn();
  } finally {
    g.setTimeout = original;
  }
}

// Short paragraph batching
{
  const reqs: MockReq[] = [];
  const service = createGoogle(async (req, signal) => {
    reqs.push({ ...req, signal });
    const body = new URLSearchParams(req.body ?? '');
    const qs = body.getAll('q');
    check('google short batch sends expected URL params', req.url.includes('client=gtx') && req.url.includes('dt=t') && req.url.includes('sl=auto') && req.url.includes('tl=zh-CN'), req.url);
    check('google short batch POST headers', req.headers?.['Content-Type']?.includes('application/x-www-form-urlencoded') === true, String(req.headers?.['Content-Type']));
    deepEq('google short batch preserves input order', qs, ['one', 'two']);
    return response(true, 200, JSON.stringify([['一'], 'two-translated']));
  });
  const out = await service.translate(['one', 'two'], 'zh-CN');
  deepEq('google decodes mixed array/string batch response items', out, ['一', 'two-translated']);
  eq('google batches short paragraphs into one request', reqs.length, 1);
  eq('google short batch method is POST', reqs[0]?.method, 'POST');
}
{
  let calls = 0;
  const service = createGoogle(async () => {
    calls++;
    return response(true, 200, '[]');
  });
  deepEq('google handles empty input without requests', await service.translate([], 'zh-CN'), []);
  eq('google empty input makes no requests', calls, 0);
}
{
  const { service } = mockGoogle((req) => {
    if (req.method === 'POST') return response(true, 200, JSON.stringify([['< t0 >译</t0 >']]));
    return echoChunks(req);
  });
  const out = await service.translate(['<t0>原文</t0>'], 'zh-CN');
  deepEq('google normalizes whitespace inside response pseudo tags', out, ['<t0>译</t0>']);
}
{
  const reqs: MockReq[] = [];
  const texts = ['a'.repeat(2000), 'b'.repeat(2000), 'c'.repeat(2000)];
  const service = createGoogle(async (req) => {
    reqs.push({ ...req });
    return response(true, 200, JSON.stringify(formChunks(req).map((q) => `T:${q.slice(0, 1)}`)));
  });
  const out = await service.translate(texts, 'zh-CN');
  deepEq('google maps grouped batch results back by index', out, ['T:a', 'T:b', 'T:c']);
  const sizes = reqs.map((r) => formChunks(r).length).sort();
  deepEq('google splits batches that exceed the 4500-char budget', sizes, [1, 2]);
}
{
  const calls: number[] = [];
  const service = createGoogle(async (req) => {
    if (req.method === 'GET') {
      const qs = formChunks(req);
      calls.push(qs.length);
      return response(true, 200, JSON.stringify({ sentences: [{ trans: `GET:${qs[0]}` }] }));
    }
    const qs = formChunks(req);
    calls.push(qs.length);
    if (qs.length > 1) return response(true, 200, JSON.stringify([['only-one']]));
    return response(true, 200, JSON.stringify([[`POST:${qs[0]}`]]));
  });
  const out = await service.translate(['one', 'two'], 'zh-CN');
  deepEq('google falls back to GET when batch response length mismatches', out, ['GET:one', 'GET:two']);
  check('google fallback uses one GET per failed paragraph', calls[0] === 2 && calls.slice(1).every((n) => n === 1), JSON.stringify(calls));
}
{
  const reqs: MockReq[] = [];
  const service = createGoogle(async (req) => {
    reqs.push({ ...req });
    if (req.method === 'GET') {
      return response(true, 200, JSON.stringify({ sentences: [{ trans: '甲' }, { trans: '' }, { trans: '乙' }] }));
    }
    return response(true, 200, 'not valid json');
  });
  const out = await service.translate(['one'], 'zh-CN');
  deepEq('google falls back to GET when batch JSON is malformed', out, ['甲乙']);
  check('google GET passes query in URL', reqs.some((r) => r.method === 'GET' && r.url.includes('translate_a/single') && r.url.includes('q=one')), JSON.stringify(reqs.map((r) => r.url)));
  deepEq('google GET joins sentence fragments including empty ones', out, ['甲乙']);
}
{
  const reqs: MockReq[] = [];
  const service = createGoogle(async (req) => {
    reqs.push({ ...req });
    return response(true, 200, JSON.stringify(formChunks(req).map((q) => `译:${q}`)));
  });
  const long = 'a'.repeat(4200);
  const outZh = (await service.translate([long], 'zh-CN'))[0] ?? '';
  const chunks = splitLong(long, 1400);
  eq('google long paragraph targets zh-CN concatenates chunks without spaces', outZh, chunks.map((c) => `译:${c}`).join(''));
  const before = reqs.length;
  const outEn = (await service.translate([long], 'en'))[0] ?? '';
  eq('google long paragraph targets en separates chunks with spaces', outEn, chunks.map((c) => `译:${c}`).join(' '));
  check('google long paragraph uses POST batches only', reqs.slice(before).every((r) => r.method === 'POST'));
}
{
  const { service } = mockGoogle((req) => {
    if (req.method === 'GET') return echoChunks(req);
    const qs = formChunks(req);
    if (qs.some((q) => q.includes('BAD'))) return response(true, 200, JSON.stringify(qs.map(() => [''])));
    return echoChunks(req);
  });
  const out = await withInstantTimers(() => service.translate(['good', 'BAD', 'fine'], 'zh-CN'));
  deepEq('google retries empty batch items through GET and keeps all results', out, ['GET:good', 'GET:BAD', 'GET:fine']);
}

// Long paragraph failure isolation and fallback
{
  const service = createGoogle(async (req) => {
    if (req.method === 'GET') return response(false, 400, 'bad get');
    const qs = formChunks(req);
    if (qs.some((q) => q.includes('FAILMARKER'))) return response(false, 400, 'bad chunk');
    return response(true, 200, JSON.stringify([[`译:${qs[0]}`]]));
  });
  const filler = 'This is a normal sentence without any marker. '.repeat(45);
  const text = `${filler}FAILMARKER should fail here. ${filler}`;
  const out = (await service.translate([text], 'zh-CN'))[0] ?? '';
  const chunks = splitLong(text, 1400);
  check(
    'google long paragraph drops only the failed chunk and keeps siblings',
    out.length > 0 && !out.includes('FAILMARKER') && (out.match(/译:/g) ?? []).length >= 1 && chunks.length > 1,
    `outLen=${out.length} chunks=${chunks.length}`,
  );
}
{
  let postCalls = 0;
  let getCalls = 0;
  const service = createGoogle(async (req) => {
    if (req.method === 'POST') {
      postCalls++;
      if (postCalls === 1) return response(false, 500, 'server error');
      return response(true, 200, JSON.stringify(formChunks(req).map((q) => [`译:${q}`])));
    }
    getCalls++;
    return echoChunks(req);
  });
  const out = await withInstantTimers(() => service.translate(['hello'], 'zh-CN'));
  deepEq('google batch POST retries 5xx once then succeeds', out, ['译:hello']);
  check('google 5xx retry makes two POST attempts and no GET', postCalls === 2 && getCalls === 0, `post=${postCalls} get=${getCalls}`);
}
{
  let postCalls = 0;
  let getCalls = 0;
  const service = createGoogle(async (req) => {
    if (req.method === 'POST') {
      postCalls++;
      return response(false, 400, 'bad request');
    }
    getCalls++;
    return echoChunks(req);
  });
  const { error, isError } = await expectRejects(service.translate(['only'], 'zh-CN'));
  check(
    'google 400 batch failure throws non-retryable ServiceError',
    isError && error instanceof ServiceError && !error.retryable && error.message === 'Google 400: bad request',
  );
  check('google 400 batch failure does not retry or fall back to GET', postCalls === 1 && getCalls === 0, `post=${postCalls} get=${getCalls}`);
}
{
  let postCalls = 0;
  let getCalls = 0;
  const service = createGoogle(async (req) => {
    if (req.method === 'POST') {
      postCalls++;
      return response(false, 400, 'batch rejected');
    }
    getCalls++;
    return echoChunks(req);
  });
  const { error, isError } = await expectRejects(service.translate(['good', 'fine'], 'zh-CN'));
  check(
    'google batch rejection on all short paragraphs throws that error',
    isError && error instanceof ServiceError && !error.retryable && error.message === 'Google 400: batch rejected',
  );
  check('google batch rejection does not trigger GET fallback', postCalls === 1 && getCalls === 0, `post=${postCalls} get=${getCalls}`);
}
{
  let getCalls = 0;
  const service = createGoogle(async (req) => {
    if (req.method === 'POST') return response(true, 200, '[]');
    getCalls++;
    if (getCalls === 1) return response(false, 429, 'throttled', { retryAfter: '2' });
    return response(true, 200, JSON.stringify({ sentences: [{ trans: 'after-retry' }] }));
  });
  const out = await withInstantTimers(() => service.translate(['hello'], 'zh-CN'));
  deepEq('google GET retries 429 once then returns the translation', out, ['after-retry']);
  eq('google GET 429 retry sends two GET requests', getCalls, 2);
}
{
  let getCalls = 0;
  const service = createGoogle(async (req) => {
    if (req.method === 'POST') return response(true, 200, '[]');
    getCalls++;
    return response(false, 503, 'down', { retryAfter: '1.5' });
  });
  const { error, isError } = await withInstantTimers(async () => {
    try {
      await service.translate(['hello'], 'zh-CN');
      return { error: null, isError: false };
    } catch (error) {
      return { error, isError: true };
    }
  });
  check(
    'google GET 5xx retries once then throws retryable ServiceError with Retry-After',
    isError &&
      error instanceof ServiceError &&
      error.retryable &&
      error.retryAfterMs === 1500 &&
      error.message === 'Google 503: down' &&
      getCalls === 2,
  );
}
{
  let getCalls = 0;
  const service = createGoogle(async (req) => {
    if (req.method === 'POST') return response(true, 200, '[]');
    getCalls++;
    return response(true, 200, JSON.stringify({ sentences: [] }));
  });
  const { error, isError } = await withInstantTimers(async () => {
    try {
      await service.translate(['hello'], 'zh-CN');
      return { error: null, isError: false };
    } catch (error) {
      return { error, isError: true };
    }
  });
  check(
    'google GET empty 200 response retries and reports retryable failure',
    isError && error instanceof ServiceError && error.retryable && error.message === 'Google: empty response' && getCalls === 2,
  );
}
{
  let postCalls = 0;
  const service = createGoogle(async (req) => {
    postCalls++;
    if (postCalls === 1) return response(true, 200, JSON.stringify([['']]));
    return response(true, 200, JSON.stringify(formChunks(req).map((q) => [`译:${q}`])));
  });
  const out = await withInstantTimers(() => service.translate(['hello'], 'zh-CN'));
  deepEq('google batch empty response retries POST and recovers', out, ['译:hello']);
  eq('google batch empty response used two attempts', postCalls, 2);
}
{
  let calls = 0;
  const service = createGoogle(async () => {
    calls++;
    return response(true, 200, '[]');
  });
  const controller = new AbortController();
  controller.abort();
  const out = await service.translate(['a', 'b'], 'zh-CN', controller.signal);
  deepEq('google returns blank slots when aborted before start', out, ['', '']);
  eq('google aborted call makes no requests', calls, 0);
}
{
  let postCalls = 0;
  let getCalls = 0;
  const service = createGoogle(async (req) => {
    if (req.method === 'POST') postCalls++;
    else getCalls++;
    return response(false, 400, 'nope');
  });
  const { error, isError } = await expectRejects(service.translate(['x'.repeat(4200)], 'zh-CN'));
  check(
    'google long paragraph surfaces the underlying chunk error when all chunks fail',
    isError && error instanceof ServiceError && !error.retryable && error.message === 'Google 400: nope',
  );
  check(
    'google long paragraph failure isolates chunks via POST then GET',
    postCalls === 4 && getCalls === 3,
    `post=${postCalls} get=${getCalls}`,
  );
}
{
  let calls = 0;
  const service = createGoogle(async (req) => {
    calls++;
    const qs = formChunks(req);
    if (qs.length === 2) return response(false, 400, 'bad group');
    return echoChunks(req);
  });
  const texts = ['a'.repeat(2000), 'b'.repeat(2000), 'c'.repeat(2000)];
  const out = await service.translate(texts, 'zh-CN');
  check('google keeps successful groups when one short group fails', out[2] === `译:${texts[2]}` && out[0] === '' && out[1] === '', JSON.stringify(out));
  check('google partial group failure returns partial results instead of throwing', calls === 2, `calls=${calls}`);
}

finish();
