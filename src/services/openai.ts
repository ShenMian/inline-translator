import { proxyFetch, type ProxyRequest, type ProxyResponse } from '../lib/messaging';
import type { Settings } from '../lib/settings';
import { parseOpenAIArray } from './codec';
import { parseRetryAfter, retryableStatus, ServiceError, ShapeError, splitOnShapeError, type TranslateService } from './types';

type Fetcher = (req: ProxyRequest, signal?: AbortSignal) => Promise<ProxyResponse>;

const LANG_NAMES: Record<string, string> = {
  'zh-CN': 'Simplified Chinese',
  'zh-TW': 'Traditional Chinese',
  en: 'English',
  ja: 'Japanese',
  ko: 'Korean',
  fr: 'French',
  de: 'German',
  es: 'Spanish',
  ru: 'Russian',
  pt: 'Portuguese',
  it: 'Italian',
  ar: 'Arabic',
  hi: 'Hindi',
  th: 'Thai',
  vi: 'Vietnamese',
  id: 'Indonesian',
};

function parseArray(content: string, expected: number): string[] {
  const arr = parseOpenAIArray(content, expected);
  if (!arr) throw new ShapeError('OpenAI: response array length mismatch');
  return arr;
}

export function createOpenAI(cfg: Settings['openai'], fetchImpl: Fetcher = proxyFetch): TranslateService {
  async function ask(texts: string[], langName: string, signal?: AbortSignal): Promise<string> {
    const system =
      `You are a professional web-page translator. Translate every string in the user's JSON array into ${langName}. ` +
      'Strict rules: preserve all placeholders exactly as-is and in place — <tN>...</tN> are inline markup wrappers, {{N}} are atomic tokens; ' +
      'translate only natural language; keep URLs, code, numbers and product names unchanged; ' +
      'return ONLY a JSON array of translated strings in the same order, no explanations.';
    const res = await fetchImpl(
      {
        url: `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({
          model: cfg.model,
          temperature: 0,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: JSON.stringify(texts) },
          ],
        }),
      },
      signal,
    );
    if (!res.ok) {
      throw new ServiceError(
        `OpenAI ${res.status}: ${(res.body || res.error || '').slice(0, 300)}`,
        retryableStatus(res.status),
        parseRetryAfter(res.retryAfter),
      );
    }
    const data = JSON.parse(res.body) as { choices?: { message?: { content?: string } }[] };
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new ServiceError('OpenAI: empty response');
    return content;
  }

  return {
    id: `openai:${cfg.baseUrl.replace(/\/+$/, '')}:${cfg.model}`,
    async translate(texts, to, signal) {
      if (!cfg.apiKey) throw new ServiceError('OpenAI: API key not configured');
      const langName = LANG_NAMES[to] ?? to;
      return splitOnShapeError(async (list) => parseArray(await ask(list, langName, signal), list.length), texts, signal);
    },
  };
}
