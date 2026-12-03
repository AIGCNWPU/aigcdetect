import { createHash, randomUUID } from 'node:crypto';
import { createEgteClient } from './core/egte-client.js';
import { createTextModelClient } from './core/model-client.js';
import { importNewsArticle } from './core/news-import.js';
import { importNovelChapter } from './core/novel-import.js';
import { runTextScenario } from './core/service.js';
import { createLimiters } from './limit.mjs';
import { createOutboundFetch, proxyUrlFromEnv } from './outbound.mjs';
import { createProxiedPageRequest } from './public-request.mjs';

export function contentHash(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function enabled(value, fallback) {
  if (value == null || value === '') return fallback;
  return /^(?:1|true|yes|on)$/iu.test(String(value));
}

async function probe(fetchImpl, url) {
  try {
    const response = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(2000) });
    await response.body?.cancel?.();
    return true;
  } catch {
    return false;
  }
}

function originHealth(value) {
  const url = new URL(value);
  url.pathname = '/health';
  url.search = '';
  url.hash = '';
  return url;
}

export function createRuntime(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || createOutboundFetch(env);
  const egteClient = options.egteClient || createEgteClient({ env, fetchImpl });
  const modelClient = options.modelClient || createTextModelClient({ env, fetchImpl, logger: options.logger || console });
  const limiters = options.limiters || createLimiters(env);
  const pageRequest = options.pageRequest ?? (proxyUrlFromEnv(env) ? createProxiedPageRequest(fetchImpl) : undefined);
  const importNews = options.importNews || (url => importNewsArticle(url, pageRequest ? { request: pageRequest } : {}));
  const importNovel = options.importNovel || (url => importNovelChapter(url, pageRequest ? { request: pageRequest } : {}));
  const logger = options.logger || console;

  return {
    env,
    fetchImpl,
    egteClient,
    modelClient,
    limiters,
    analyzeDirect(scenario, payload, requestId = randomUUID()) {
      return runTextScenario(scenario, payload, { requestId, egteClient, modelClient, logger });
    },
    importNewsDirect(url) { return importNews(url); },
    importNovelDirect(url) { return importNovel(url); },
    async status() {
      const modelConfigured = Boolean(modelClient.configured);
      let egteReachable = false;
      try {
        const endpoint = egteClient.endpoint instanceof URL ? egteClient.endpoint : new URL(env.EGTE_API_URL || 'http://127.0.0.1:8012/api/v1/infer/batch');
        egteReachable = await probe(fetchImpl, endpoint);
      } catch { egteReachable = false; }
      let modelReachable = false;
      if (modelConfigured) {
        try { modelReachable = await probe(fetchImpl, env.TEXT_MODEL_API_URL || 'https://api.deepseek.com/chat/completions'); }
        catch { modelReachable = false; }
      }
      const parserEnabled = enabled(env.TEXT_IMPORT_PARSER_ENABLED, true);
      const browserEnabled = enabled(env.TEXT_IMPORT_BROWSER_ENABLED, false);
      const parserReachable = parserEnabled
        ? await probe(fetchImpl, originHealth(env.TEXT_IMPORT_PARSER_URL || 'http://127.0.0.1:8013/api/v1/html/parse'))
        : false;
      const browserReachable = browserEnabled
        ? await probe(fetchImpl, originHealth(env.TEXT_IMPORT_BROWSER_URL || 'http://127.0.0.1:8014/api/v1/render'))
        : false;
      return {
        egte: { reachable: egteReachable },
        model: modelConfigured ? { configured: true, reachable: modelReachable } : { configured: false },
        parser: { enabled: parserEnabled, reachable: parserReachable },
        browser: { enabled: browserEnabled, reachable: browserReachable },
      };
    },
  };
}
