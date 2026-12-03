import { createHash, randomUUID } from 'node:crypto';
import { lanesFor } from './lanes.mjs';
import { createEgteClient } from './core/egte-client.js';
import { createTextModelClient } from './core/model-client.js';
import { importNewsArticle } from './core/news-import.js';
import { importNovelChapter } from './core/novel-import.js';
import { runTextScenario } from './core/service.js';
import { createLimiters, runWithLanes } from './limit.mjs';
import { createOutboundFetch, proxyUrlFromEnv } from './outbound.mjs';
import { createProxiedPageRequest } from './public-request.mjs';

export function contentHash(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function enabled(value, fallback) {
  if (value == null || value === '') return fallback;
  return /^(?:1|true|yes|on)$/iu.test(String(value));
}

async function probe(fetchImpl, url, {headers,health=false}={}) {
  try {
    const response = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(2000) });
    if(!response.ok){await response.body?.cancel?.();return false;}
    if(health){
      const data=await response.json();
      return data.ready!==false && (data.status==='ok'||data.status==='healthy'||data.ready===true);
    }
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
  const importOptions = {
    ...options.importOptions,
    ...(pageRequest ? {request:pageRequest} : {}),
    textImportParserUrl:enabled(env.TEXT_IMPORT_PARSER_ENABLED,true) ? env.TEXT_IMPORT_PARSER_URL||'http://127.0.0.1:8013/api/v1/html/parse' : false,
    textImportBrowserUrl:enabled(env.TEXT_IMPORT_BROWSER_ENABLED,false) ? env.TEXT_IMPORT_BROWSER_URL||'http://127.0.0.1:8014/api/v1/render' : false,
    textImportParserTimeoutMs:env.TEXT_IMPORT_PARSER_TIMEOUT_MS,
    textImportBrowserTimeoutMs:env.TEXT_IMPORT_BROWSER_TIMEOUT_MS,
    mineruFetch:fetchImpl,
    browserFetch:fetchImpl,
  };
  const importNews = options.importNews || (url => importNewsArticle(url, importOptions));
  const importNovel = options.importNovel || (url => importNovelChapter(url, importOptions));
  const logger = options.logger || console;

  return {
    env,
    fetchImpl,
    egteClient,
    modelClient,
    limiters,
    analyze(scenario, payload, requestId = randomUUID()) { return runWithLanes(limiters, lanesFor(`/api/v1/text/${scenario.id}`, payload), () => runTextScenario(scenario, payload, { requestId, egteClient, modelClient, logger })); },
    importNews(url) { return limiters.import(() => importNews(url)); },
    importNovel(url) { return limiters.import(() => importNovel(url)); },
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
        egteReachable = await probe(fetchImpl, originHealth(endpoint), {health:true,headers:env.EGTE_API_KEY?{Authorization:`Bearer ${env.EGTE_API_KEY}`} : undefined});
      } catch { egteReachable = false; }
      let modelReachable = false;
      if (modelConfigured) {
        try {
          const endpoint=new URL(env.TEXT_MODEL_API_URL || 'https://api.deepseek.com/chat/completions');
          const local=['127.0.0.1','localhost','::1'].includes(endpoint.hostname);
          if(endpoint.protocol!=='https:' && !(endpoint.protocol==='http:' && local && env.TEXT_MODEL_ALLOW_INSECURE_LOCAL==='true'))throw new Error('Invalid model endpoint');
          endpoint.pathname=endpoint.pathname.replace(/\/chat\/completions\/?$/u,'/models');endpoint.search='';endpoint.hash='';
          modelReachable = await probe(fetchImpl, endpoint, {headers:{Authorization:`Bearer ${env.TEXT_MODEL_API_KEY?.trim()||''}`}});
        }
        catch { modelReachable = false; }
      }
      const parserEnabled = enabled(env.TEXT_IMPORT_PARSER_ENABLED, true);
      const browserEnabled = enabled(env.TEXT_IMPORT_BROWSER_ENABLED, false);
      const parserReachable = parserEnabled
        ? await probe(fetchImpl, originHealth(env.TEXT_IMPORT_PARSER_URL || 'http://127.0.0.1:8013/api/v1/html/parse'), {health:true})
        : false;
      const browserReachable = browserEnabled
        ? await probe(fetchImpl, originHealth(env.TEXT_IMPORT_BROWSER_URL || 'http://127.0.0.1:8014/api/v1/render'), {health:true})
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
