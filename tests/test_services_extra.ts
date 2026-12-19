// Unit checks for service error helpers, Edge/OpenAI adapters and service selection.
import { createSuite, expectRejects } from './helpers.ts';
import type { ProxyRequest, ProxyResponse } from '../src/lib/messaging.ts';
import { edge, createEdge } from '../src/services/edge.ts';
import { getService } from '../src/services/index.ts';
import { createOpenAI } from '../src/services/openai.ts';
import { parseRetryAfter, retryableStatus, ServiceError, ShapeError } from '../src/services/types.ts';
import * as serviceTypes from '../src/services/types.ts';

const { check, eq, deepEq, finish } = createSuite('services-extra');

// Error helpers
for (const status of [0, 429, 500, 502, 503, 599]) {
  check(`retryableStatus(${status}) is retryable`, retryableStatus(status));
}
for (const status of [200, 201, 204, 301, 302, 400, 401, 403, 404, 499]) {
  check(`retryableStatus(${status}) is not retryable`, !retryableStatus(status));
}
eq('parseRetryAfter(undefined)', parseRetryAfter(undefined), undefined);
eq('parseRetryAfter(null)', parseRetryAfter(null), undefined);
eq('parseRetryAfter(empty)', parseRetryAfter(''), undefined);
eq('parseRetryAfter(seconds)', parseRetryAfter('2'), 2000);
eq('parseRetryAfter(fractional seconds)', parseRetryAfter('1.5'), 1500);
eq('parseRetryAfter(0)', parseRetryAfter('0'), 0);
eq('parseRetryAfter(negative)', parseRetryAfter('-5'), 0);
eq('parseRetryAfter(infinity falls through)', parseRetryAfter('Infinity'), undefined);
eq('parseRetryAfter(invalid)', parseRetryAfter('soon'), undefined);
{
  const originalNow = Date.now;
  Date.now = () => 1_800_000_000_000;
  eq('parseRetryAfter(future HTTP date)', parseRetryAfter(new Date(1_800_000_005_000).toUTCString()), 5000);
  eq('parseRetryAfter(past HTTP date)', parseRetryAfter(new Date(1_800_000_000_000 - 5_000).toUTCString()), 0);
  Date.now = originalNow;
}
{
  const err = new ServiceError('boom');
  eq('ServiceError default retryable false', err.retryable, false);
  eq('ServiceError default retryAfter undefined', err.retryAfterMs, undefined);
  check('ServiceError is an Error', err instanceof Error && err.message === 'boom');
  const retry = new ServiceError('slow down', true, 1500);
  eq('ServiceError custom retryable', retry.retryable, true);
  eq('ServiceError custom retryAfterMs', retry.retryAfterMs, 1500);
  const shape = new ShapeError('bad shape');
  check('ShapeError is a retryable ServiceError', shape instanceof ServiceError && shape instanceof Error && shape.retryable === true);
  eq('ShapeError message', shape.message, 'bad shape');
}
{
  // splitOnShapeError: pass-through success and non-shape propagation.
  let calls = 0;
  const results = await serviceTypes.splitOnShapeError(
    async (list) => {
      calls++;
      return list.map((s) => s.toUpperCase());
    },
    ['a', 'b'],
    undefined,
  );
  deepEq('splitOnShapeError returns successful batch as-is', results, ['A', 'B']);
  eq('splitOnShapeError calls a successful batch once', calls, 1);
  const plainError = new Error('network down');
  const failed = await expectRejects(
    serviceTypes.splitOnShapeError(
      async () => {
        throw plainError;
      },
      ['a', 'b'],
      undefined,
    ),
  );
  check('splitOnShapeError propagates non-ServiceError errors untouched', failed.isError && failed.error === plainError);
}

// Mock fetch helpers
function response(
  ok: boolean,
  status: number,
  body: string,
  extra: Partial<ProxyResponse> = {},
): ProxyResponse {
  return { ok, status, body, ...extra };
}

type RecordedRequest = ProxyRequest & { signal?: AbortSignal };

// Edge service
eq('edge service id', edge.id, 'edge');
{
  const reqs: RecordedRequest[] = [];
  const service = createEdge(async (req, signal) => {
    reqs.push({ ...req, signal });
    const texts = JSON.parse(req.body ?? '[]') as string[];
    return response(true, 200, JSON.stringify(texts.map((text) => ({ translations: [{ text: `译:${text}` }] }))));
  });
  const out = await service.translate(['Hello'], 'zh-CN');
  deepEq('edge returns decoded translations', out, ['译:Hello']);
  const req = reqs[0]!;
  eq('edge sends POST', req.method, 'POST');
  check(
    'edge maps zh-CN to zh-Hans and includes endpoint flags',
    req.url === 'https://edge.microsoft.com/translate/translatetext?from=&to=zh-Hans&isEnterpriseClient=false',
    req.url,
  );
  eq('edge sets content-type header', req.headers?.['Content-Type'], 'application/json');
  eq('edge encodes the request body', req.body, JSON.stringify(['Hello']));
}
{
  const urls: string[] = [];
  const service = createEdge(async (req) => {
    urls.push(req.url);
    return response(true, 200, JSON.stringify([{ translations: [{ text: 'x' }] }]));
  });
  await service.translate(['a'], 'zh-TW');
  await service.translate(['a'], 'zh-HK');
  await service.translate(['a'], 'fr');
  check(
    'edge maps Chinese script targets and passes other languages through',
    urls[0]!.includes('to=zh-Hant') && urls[1]!.includes('to=zh-Hant') && urls[2]!.includes('to=fr'),
    urls.join(' | '),
  );
}
{
  const reqs: ProxyRequest[] = [];
  const service = createEdge(async (req) => {
    reqs.push(req);
    return response(true, 200, JSON.stringify([{ translations: [{ text: '译文 <b i=0>链接</b> & {{0}}' }] }]));
  });
  const [out = ''] = await service.translate(['原文 <t0>链接</t0> &amp; {{0}}'], 'zh-CN');
  deepEq('edge encodes pseudo tags and ampersands before sending', JSON.parse(reqs[0]!.body ?? '[]'), [
    '原文 <b i=0>链接</b> & {{0}}',
  ]);
  eq('edge decodes response tags back to pseudo tags', out, '译文 <t0>链接</t0> & {{0}}');
}
{
  let calls = 0;
  const service = createEdge(async () => {
    calls++;
    return response(false, 400, 'bad input');
  });
  const { error, isError } = await expectRejects(service.translate(['a'], 'zh-CN'));
  check(
    'edge 400 raises non-retryable ServiceError with status and body',
    isError &&
      error instanceof ServiceError &&
      !error.retryable &&
      error.message === 'Edge 400: bad input' &&
      error.retryAfterMs === undefined,
  );
  eq('edge 400 is not retried', calls, 1);
}
{
  let calls = 0;
  const service = createEdge(async () => {
    calls++;
    return response(false, 429, '', { error: 'rate limited', retryAfter: '3' });
  });
  const { error, isError } = await expectRejects(service.translate(['a'], 'zh-CN'));
  check(
    'edge 429 raises retryable ServiceError honoring Retry-After and error fallback',
    isError &&
      error instanceof ServiceError &&
      error.retryable &&
      error.retryAfterMs === 3000 &&
      error.message.includes('rate limited'),
  );
  eq('edge 429 is surfaced after single attempt', calls, 1);
}
{
  const sizes: number[] = [];
  let calls = 0;
  const service = createEdge(async (req) => {
    calls++;
    const texts = JSON.parse(req.body ?? '[]') as string[];
    sizes.push(texts.length);
    if (texts.length > 1) {
      return response(true, 200, JSON.stringify([{ translations: [{ text: 'only-one' }] }]));
    }
    return response(true, 200, JSON.stringify(texts.map((text) => ({ translations: [{ text: `T:${text}` }] }))));
  });
  const out = await service.translate(['a', 'b', 'c', 'd'], 'zh-CN');
  deepEq('edge shape error splits batch and keeps all results', out, ['T:a', 'T:b', 'T:c', 'T:d']);
  check(
    'edge splitOnShapeError bisects the malformed batch',
    sizes[0] === 4 && sizes.slice(1).sort((x, y) => x - y).join(',') === '1,1,1,1,2,2',
    JSON.stringify({ sizes, calls }),
  );
}
{
  const service = createEdge(async () => response(true, 200, '{"bad":true}'));
  const { error, isError } = await expectRejects(service.translate(['a'], 'zh-CN'));
  check('edge rejects non-array response shape with ShapeError', isError && error instanceof ShapeError);
}
{
  const service = createEdge(async () => response(true, 200, '[{}]'));
  deepEq('edge maps missing translations to an empty string', await service.translate(['a'], 'zh-CN'), ['']);
}
{
  const service = createEdge(async () => response(true, 200, 'not json'));
  const { error, isError } = await expectRejects(service.translate(['a'], 'zh-CN'));
  check('edge lets invalid JSON fail', isError && error instanceof SyntaxError);
}
{
  const signals: (AbortSignal | undefined)[] = [];
  const service = createEdge(async (_req, signal) => {
    signals.push(signal);
    return response(true, 200, '[{"translations":[{"text":"ok"}]}]');
  });
  const controller = new AbortController();
  await service.translate(['a'], 'zh-CN', controller.signal);
  eq('edge forwards the abort signal to fetch', signals[0], controller.signal);
}
{
  const service = createEdge(async () => response(true, 200, '[]'));
  deepEq('edge handles an empty batch', await service.translate([], 'zh-CN'), []);
}

// OpenAI service
{
  let calls = 0;
  const service = createOpenAI(
    { baseUrl: 'https://api.test/v1', apiKey: '', model: 'gpt-x' },
    async () => {
      calls++;
      return response(true, 200, '{}');
    },
  );
  const { error, isError } = await expectRejects(service.translate(['a'], 'zh-CN'));
  check(
    'openai rejects missing API key before making a request',
    isError && error instanceof ServiceError && !error.retryable && error.message === 'OpenAI: API key not configured' && calls === 0,
  );
  eq(
    'openai id normalizes trailing slashes in baseUrl',
    createOpenAI({ baseUrl: 'https://api.test/v1///', apiKey: 'k', model: 'gpt-x' }).id,
    'openai:https://api.test/v1:gpt-x',
  );
}
{
  const reqs: RecordedRequest[] = [];
  const service = createOpenAI(
    { baseUrl: 'https://api.test/v1///', apiKey: 'secret', model: 'gpt-x' },
    async (req, signal) => {
      reqs.push({ ...req, signal });
      const body = JSON.parse(req.body ?? '{}') as {
        messages: { role: string; content: string }[];
      };
      const userTexts = JSON.parse(body.messages[1]!.content) as string[];
      return response(
        true,
        200,
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(userTexts.map((t) => `译:${t}`)) } }] }),
      );
    },
  );
  const controller = new AbortController();
  const out = await service.translate(['Hello', 'World'], 'zh-CN', controller.signal);
  deepEq('openai translates each returned array entry', out, ['译:Hello', '译:World']);
  const req = reqs[0]!;
  eq('openai trims trailing slash before /chat/completions', req.url, 'https://api.test/v1/chat/completions');
  eq('openai sends POST', req.method, 'POST');
  eq('openai sets authorization header', req.headers?.Authorization, 'Bearer secret');
  eq('openai sets JSON content type', req.headers?.['Content-Type'], 'application/json');
  eq('openai forwards abort signal', req.signal, controller.signal);
  const body = JSON.parse(req.body ?? '{}') as {
    model: string;
    temperature: number;
    messages: { role: string; content: string }[];
  };
  eq('openai body model', body.model, 'gpt-x');
  eq('openai body temperature', body.temperature, 0);
  eq('openai system message role', body.messages[0]?.role, 'system');
  check('openai system message names the target language', body.messages[0]!.content.includes('Simplified Chinese'));
  check(
    'openai system message states placeholder rules',
    body.messages[0]!.content.includes('<tN>...</tN>') && body.messages[0]!.content.includes('{{N}}'),
  );
  eq('openai user message is the JSON-encoded input array', body.messages[1]!.content, JSON.stringify(['Hello', 'World']));
}
{
  let system = '';
  const service = createOpenAI(
    { baseUrl: 'https://api.test/v1', apiKey: 'k', model: 'm' },
    async (req) => {
      const body = JSON.parse(req.body ?? '{}') as { messages: { content: string }[] };
      system = body.messages[0]!.content;
      return response(true, 200, JSON.stringify({ choices: [{ message: { content: '["译文"]' } }] }));
    },
  );
  await service.translate(['Hello'], 'xx');
  check('openai passes unknown language codes through as the language name', system.includes('into xx.'));
}
{
  const sizes: number[] = [];
  const service = createOpenAI(
    { baseUrl: 'https://api.test/v1', apiKey: 'k', model: 'm' },
    async (req) => {
      const body = JSON.parse(req.body ?? '{}') as { messages: { content: string }[] };
      const list = JSON.parse(body.messages[1]!.content) as string[];
      sizes.push(list.length);
      if (list.length > 1) {
        return response(true, 200, JSON.stringify({ choices: [{ message: { content: '["only-one"]' } }] }));
      }
      return response(
        true,
        200,
        JSON.stringify({ choices: [{ message: { content: JSON.stringify([`T:${list[0]}`]) } }] }),
      );
    },
  );
  const out = await service.translate(['a', 'b', 'c', 'd'], 'fr');
  deepEq('openai shape mismatch splits recursively and keeps all results', out, ['T:a', 'T:b', 'T:c', 'T:d']);
  check(
    'openai sends the expected request sizes after bisection',
    sizes[0] === 4 && sizes.slice(1).sort((x, y) => x - y).join(',') === '1,1,1,1,2,2',
    JSON.stringify(sizes),
  );
}
{
  const service = createOpenAI(
    { baseUrl: 'https://api.test/v1', apiKey: 'k', model: 'm' },
    async (req) => {
      const body = JSON.parse(req.body ?? '{}') as { messages: { content: string }[] };
      const list = JSON.parse(body.messages[1]!.content) as string[];
      return response(
        true,
        200,
        JSON.stringify({
          choices: [{ message: { content: `思考\n\`\`\`json\n{"translations": ${JSON.stringify(list.map((t) => `W:${t}`))}}\n\`\`\`` } }],
        }),
      );
    },
  );
  deepEq('openai accepts fenced wrapper object output', await service.translate(['a', 'b'], 'ja'), ['W:a', 'W:b']);
}
{
  let calls = 0;
  const service = createOpenAI(
    { baseUrl: 'https://api.test/v1', apiKey: 'k', model: 'm' },
    async () => {
      calls++;
      return response(false, 401, 'invalid key');
    },
  );
  const { error, isError } = await expectRejects(service.translate(['a'], 'zh-CN'));
  check(
    'openai 401 raises non-retryable ServiceError',
    isError && error instanceof ServiceError && !error.retryable && error.message === 'OpenAI 401: invalid key',
  );
  eq('openai 401 is not split-retried', calls, 1);
}
{
  let calls = 0;
  const service = createOpenAI(
    { baseUrl: 'https://api.test/v1', apiKey: 'k', model: 'm' },
    async () => {
      calls++;
      return response(false, 503, '', { error: 'overloaded', retryAfter: '4' });
    },
  );
  const { error, isError } = await expectRejects(service.translate(['a'], 'zh-CN'));
  check(
    'openai 503 raises retryable ServiceError with Retry-After',
    isError && error instanceof ServiceError && error.retryable && error.retryAfterMs === 4000 && error.message.includes('overloaded'),
  );
  eq('openai 503 fails after one call', calls, 1);
}
{
  let calls = 0;
  const service = createOpenAI(
    { baseUrl: 'https://api.test/v1', apiKey: 'k', model: 'm' },
    async () => {
      calls++;
      return response(true, 200, JSON.stringify({ choices: [{ message: { content: '' } }] }));
    },
  );
  const { error, isError } = await expectRejects(service.translate(['a'], 'zh-CN'));
  check(
    'openai empty content raises non-retryable ServiceError',
    isError && error instanceof ServiceError && !error.retryable && error.message === 'OpenAI: empty response',
  );
  eq('openai empty content does not trigger shape splitting', calls, 1);
}
{
  let calls = 0;
  const service = createOpenAI(
    { baseUrl: 'https://api.test/v1', apiKey: 'k', model: 'm' },
    async () => {
      calls++;
      return response(true, 200, JSON.stringify({ choices: [{ message: { content: 'not json' } }] }));
    },
  );
  const { error, isError } = await expectRejects(service.translate(['a', 'b'], 'zh-CN'));
  check('openai malformed JSON propagates ShapeError after splitting', isError && error instanceof ShapeError);
  check('openai malformed JSON attempts split children', calls === 3, `calls=${calls}`);
}

// Service selection
{
  const base = {
    targetLang: 'zh-CN',
    auto: false,
    autoSites: {},
    openai: { baseUrl: 'https://api.test/v1/', apiKey: 'k', model: 'm' },
    style: 'none' as const,
    pending: 'skeleton' as const,
    floating: true,
    customRules: [],
  };
  eq('getService google by default', getService({ ...base, service: 'google' }).id, 'google');
  eq('getService returns edge adapter', getService({ ...base, service: 'edge' }).id, 'edge');
  eq(
    'getService creates openai adapter from settings',
    getService({ ...base, service: 'openai' }).id,
    'openai:https://api.test/v1:m',
  );
  eq(
    'getService falls back to google for unknown service ids',
    getService({ ...base, service: 'mystery' as 'google' }).id,
    'google',
  );
  check('services/index ServiceError matches types ServiceError', (await import('../src/services/index.ts')).ServiceError === serviceTypes.ServiceError);
}

finish();
