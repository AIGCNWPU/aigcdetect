import { TextAnalysisError } from './core/text-analysis-error.js';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { NovelImportError } from './core/novel-import.js';
import { integerEnv, loadEnvFile, requiredToken } from './env.mjs';
import { isPublicPath, lanesFor, MCP_PATH, REST_PATHS, STATUS_PATH } from './lanes.mjs';
import { runWithLanes } from './limit.mjs';
import { createMcpServer } from './mcp/app.mjs';
import { contentHash, createRuntime } from './runtime.mjs';

const IMPORT_BYTES = 16 * 1024;
const DETECT_BYTES = 4 * 1024 * 1024;

export function bearerMatches(header, token) {
  const actual = Buffer.from(String(header || ''));
  const expected = Buffer.from(`Bearer ${token}`);
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

function send(response, status, body, extra = {}) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(payload),
    ...extra,
  });
  response.end(payload);
}

function readJsonBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(request.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      reject(new NovelImportError('REQUEST_TOO_LARGE', '请求内容超过允许大小。', { status: 413 }));
      request.resume();
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    request.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        fail(new NovelImportError('REQUEST_TOO_LARGE', '请求内容超过允许大小。', { status: 413 }));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new NovelImportError('INVALID_JSON', '请求内容必须是有效JSON。', { status: 400 }));
      }
    });
    request.on('error', fail);
  });
}

function errorBody(error, requestId) {
  const exposed=(error instanceof TextAnalysisError||error instanceof NovelImportError)&&error.expose!==false;
  const code=exposed?error.code:'INTERNAL_ERROR';
  const status=exposed&&Number.isInteger(error.status)?error.status:500;
  const message=exposed?error.message:'服务处理失败，请检查服务端日志。';
  return { status, body: { error: { code, message }, ...(exposed && error?.details ? { details: error.details } : {}), requestId } };
}

function dedicatedPayload(pathname, payload) {
  if (pathname === '/api/v1/text/news/ai-risk') return { ...payload, action: 'analyze', checks: ['ai-risk'] };
  if (pathname === '/api/v1/text/news/proofreading') return { ...payload, action: 'analyze', checks: ['proofreading'] };
  if (pathname === '/api/v1/text/novel/ai-risk') return { ...payload, action: 'analyze', checks: ['ai-risk'] };
  if (pathname === '/api/v1/text/novel/quality') {
    const requested = Array.isArray(payload?.checks) ? payload.checks.filter(item => item === 'repetition' || item === 'padding') : [];
    return { ...payload, action: 'analyze', checks: requested.length ? [...new Set(requested)] : ['repetition', 'padding'] };
  }
  if (pathname === '/api/v1/text/novel/rewrite') {
    const { checks: _checks, ...rest } = payload || {};
    return { ...rest, action: 'rewrite' };
  }
  return payload;
}

function attachNovelChapterHashes(payload, result) {
  const chapters = Array.isArray(payload?.chapters) ? payload.chapters : [];
  const results = result?.aiRisk?.chapterResults;
  if (!chapters.length || !Array.isArray(results)) return result;
  const hashes = new Map(chapters.map((chapter, index) => {
    const id = typeof chapter?.localId === 'string' && chapter.localId.trim() ? chapter.localId.trim().slice(0, 80) : `chapter-${index + 1}`;
    const content = typeof chapter?.content === 'string' ? chapter.content : '';
    return [id, contentHash(content)];
  }));
  for (const chapter of results) {
    if (hashes.has(chapter.chapterId)) chapter.contentHash = hashes.get(chapter.chapterId);
  }
  return result;
}

async function dispatch(runtime, pathname, payload, requestId) {
  const operation = dedicatedPayload(pathname, payload);
  const lanes = lanesFor(pathname, operation);
  if (pathname.endsWith('/import')) {
    if (typeof operation.url !== 'string' || !operation.url.trim()) {
      throw new NovelImportError('INVALID_URL', pathname.includes('/news/') ? '请提供新闻网页链接。' : '请提供章节网页链接。', { status: 400, sourceUrl: operation.url });
    }
    const url = operation.url.trim();
    const load = pathname.includes('/news/') ? () => runtime.importNewsDirect(url) : () => runtime.importNovelDirect(url);
    return runWithLanes(runtime.limiters, lanes, load);
  }
  const scenario = { id: pathname.includes('/news') ? 'news' : 'novel' };
  const data = await runWithLanes(runtime.limiters, lanes, () => runtime.analyzeDirect(scenario, operation, requestId));
  return scenario.id === 'novel' ? attachNovelChapterHashes(operation, data) : data;
}

async function handleMcp(runtime, request, response) {
  const mcp = createMcpServer(runtime);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  response.on('close', () => {
    void transport.close();
    void mcp.close();
  });
  try {
    await mcp.connect(transport);
    await transport.handleRequest(request, response);
  } catch {
    if (!response.headersSent) send(response, 500, { error: { code: 'INTERNAL_ERROR', message: '服务处理失败。' } });
  }
}

export function createHttpServer({ env = process.env, runtime = createRuntime({ env }), token = requiredToken(env) } = {}) {
  const server = http.createServer(async (request, response) => {
    const requestId = randomUUID();
    if (!bearerMatches(request.headers.authorization, token)) {
      send(response, 401, { error: { code: 'UNAUTHORIZED', message: '需要 Bearer 令牌。' }, requestId }, { 'WWW-Authenticate': 'Bearer' });
      return;
    }
    let pathname;
    try { pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); }
    catch { send(response, 400, { error: { code: 'BAD_URL', message: '无效地址。' }, requestId }); return; }
    if (pathname === MCP_PATH) {
      // This service is stateless: clients must not open a persistent GET SSE stream.
      if (request.method !== 'POST') {
        send(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '请使用 POST。' }, requestId }, { Allow: 'POST' });
        return;
      }
      await handleMcp(runtime, request, response);
      return;
    }
    if (!REST_PATHS.includes(pathname)) {
      send(response, 404, { error: { code: 'NOT_FOUND', message: '接口不存在。' }, requestId });
      return;
    }
    if (pathname === STATUS_PATH) {
      if (request.method !== 'GET' && request.method !== 'POST') {
        send(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '请使用 GET 或 POST。' }, requestId }, { Allow: 'GET, POST' });
        return;
      }
      if (request.method === 'POST') {
        try { await readJsonBody(request, IMPORT_BYTES); }
        catch (error) {
          const mapped = errorBody(error, requestId);
          send(response, mapped.status, mapped.body);
          return;
        }
      } else request.resume();
      try {
        send(response, 200, { data: await runtime.status(), requestId });
      } catch (error) {
        const mapped = errorBody(error, requestId);
        send(response, mapped.status, mapped.body);
      }
      return;
    }
    if (request.method !== 'POST') {
      send(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '请使用 POST。' }, requestId }, { Allow: 'POST' });
      return;
    }
    try {
      const payload = await readJsonBody(request, pathname.endsWith('/import') ? IMPORT_BYTES : DETECT_BYTES);
      const data = await dispatch(runtime, pathname, payload, requestId);
      send(response, 200, { data, requestId });
    } catch (error) {
      const mapped = errorBody(error, requestId);
      send(response, mapped.status, mapped.body);
    }
  });
  const timeout = integerEnv(env, ['SERVICE_HTTP_TIMEOUT_MS', 'API_HTTP_TIMEOUT_MS', 'MCP_HTTP_TIMEOUT_MS'], 1_800_000, { min: 1_000, max: 3_600_000 });
  server.requestTimeout = timeout;
  server.headersTimeout = timeout;
  return server;
}

export function providerToken(env=process.env) {
  const token=env.MCP_AUTH_TOKEN?.trim();
  if(!token)throw new Error('服务商入口需要环境变量 MCP_AUTH_TOKEN。');
  return token;
}
export function createProviderHttpServer(options={}) {
  const env=options.env||process.env;
  return createHttpServer({...options,env,token:options.token||requiredToken(env)});
}
export { isPublicPath };

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  loadEnvFile();
  try {
    const host = process.env.SERVICE_HOST || process.env.API_HOST || '127.0.0.1';
    const port = integerEnv(process.env, ['SERVICE_PORT', 'API_PORT'], 8088, { min: 1, max: 65535 });
    createHttpServer().listen(port, host, () => {
      console.error(`新闻与网文检测服务正在监听 http://${host}:${port}`);
    });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
