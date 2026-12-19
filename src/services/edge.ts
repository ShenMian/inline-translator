import { proxyFetch, type ProxyRequest, type ProxyResponse } from '../lib/messaging';
import { decodeEdgeRich, encodeEdgeRich } from './codec';
import { parseRetryAfter, retryableStatus, ServiceError, ShapeError, splitOnShapeError, type TranslateService } from './types';

/** Edge internal unauthenticated endpoint; body is a string array, batched with <b i=N> tag round-trip. */
const ENDPOINT = 'https://edge.microsoft.com/translate/translatetext';

const LANG_MAP: Record<string, string> = {
  'zh-CN': 'zh-Hans',
  'zh-TW': 'zh-Hant',
  'zh-HK': 'zh-Hant',
};

type Fetcher = (req: ProxyRequest, signal?: AbortSignal) => Promise<ProxyResponse>;

export function createEdge(fetchImpl: Fetcher = proxyFetch): TranslateService {
  async function ask(texts: string[], target: string, signal?: AbortSignal): Promise<string[]> {
    const url = `${ENDPOINT}?from=&to=${encodeURIComponent(target)}&isEnterpriseClient=false`;
    const res = await fetchImpl(
      {
        url,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(texts.map(encodeEdgeRich)),
      },
      signal,
    );
    if (!res.ok) {
      throw new ServiceError(
        `Edge ${res.status}: ${(res.body || res.error || '').slice(0, 200)}`,
        retryableStatus(res.status),
        parseRetryAfter(res.retryAfter),
      );
    }
    const data = JSON.parse(res.body) as { translations?: { text?: string }[] }[];
    if (!Array.isArray(data) || data.length !== texts.length) {
      throw new ShapeError('Edge: unexpected response shape');
    }
    return data.map((d) => decodeEdgeRich(d.translations?.[0]?.text ?? ''));
  }

  return {
    id: 'edge',
    async translate(texts, to, signal) {
      const target = LANG_MAP[to] ?? to;
      return splitOnShapeError((list) => ask(list, target, signal), texts, signal);
    },
  };
}

export const edge: TranslateService = createEdge();
