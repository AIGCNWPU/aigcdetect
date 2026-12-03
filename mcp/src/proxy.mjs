import http from 'node:http';
import https from 'node:https';
import { pathToFileURL } from 'node:url';
import { integerEnv, loadEnvFile, requiredToken } from './env.mjs';
import { bearerMatches, isPublicPath } from './http.mjs';

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;

function send(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
    Connection: 'close',
  });
  response.end(payload);
}

function readBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(request.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      reject(Object.assign(new Error('请求内容超过允许大小。'), { status: 413, code: 'REQUEST_TOO_LARGE' }));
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
        fail(Object.assign(new Error('请求内容超过允许大小。'), { status: 413, code: 'REQUEST_TOO_LARGE' }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    request.on('error', fail);
  });
}

export function createProxyServer({
  env = process.env,
  token = requiredToken(env),
  upstream = env.SERVICE_UPSTREAM || env.API_UPSTREAM || 'http://127.0.0.1:8088',
  maxConnections = integerEnv(env, ['SERVICE_PROXY_MAX_CONNECTIONS', 'API_PROXY_MAX_CONNECTIONS'], 64, { min: 1, max: 100_000 }),
  maxBytes = integerEnv(env, ['SERVICE_PROXY_MAX_BYTES', 'API_PROXY_MAX_BYTES'], DEFAULT_MAX_BYTES, { min: 1024, max: 32 * 1024 * 1024 }),
  timeoutMs = integerEnv(env, ['SERVICE_PROXY_TIMEOUT_MS', 'API_PROXY_TIMEOUT_MS'], 1_800_000, { min: 1_000, max: 3_600_000 }),
} = {}) {
  const target = new URL(upstream);
  const transport = target.protocol === 'https:' ? https : http;
  let open = 0;
  const server = http.createServer(async (request, response) => {
    if (open > maxConnections) {
      send(response, 429, { error: { code: 'BUSY', message: '当前连接较多，请稍后重试。' } });
      response.socket?.destroy();
      return;
    }
    if (!bearerMatches(request.headers.authorization, token)) {
      send(response, 401, { error: { code: 'UNAUTHORIZED', message: '需要 Bearer 令牌。' } });
      return;
    }
    let pathname;
    try { pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); }
    catch { send(response, 400, { error: { code: 'BAD_URL', message: '无效地址。' } }); return; }
    if (!isPublicPath(pathname)) {
      send(response, 404, { error: { code: 'NOT_FOUND', message: '接口不存在。' } });
      request.resume();
      return;
    }
    let body;
    try { body = await readBody(request, maxBytes); }
    catch (error) {
      send(response, error.status || 500, { error: { code: error.code || 'REQUEST_TOO_LARGE', message: '请求内容超过允许大小。' } });
      return;
    }
    const headers = { ...request.headers, host: target.host, 'content-length': body.length };
    delete headers.connection;
    delete headers['transfer-encoding'];
    delete headers['keep-alive'];
    const upstreamRequest = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method: request.method,
      path: `${pathname}${new URL(request.url, 'http://localhost').search}`,
      headers,
      timeout: timeoutMs,
    }, upstreamResponse => {
      response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    });
    upstreamRequest.on('timeout', () => upstreamRequest.destroy(new Error('timeout')));
    upstreamRequest.on('error', () => {
      if (!response.headersSent) send(response, 502, { error: { code: 'UPSTREAM_UNAVAILABLE', message: '检测服务暂时不可达。' } });
      else response.destroy();
    });
    upstreamRequest.end(body);
  });
  server.on('connection', socket => {
    open += 1;
    socket.on('close', () => { open -= 1; });
  });
  server.requestTimeout = timeoutMs;
  server.headersTimeout = timeoutMs;
  server.keepAliveTimeout = 5_000;
  return server;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  loadEnvFile();
  try {
    const host = process.env.SERVICE_PROXY_HOST || process.env.API_PROXY_HOST || '127.0.0.1';
    const port = integerEnv(process.env, ['SERVICE_PROXY_PORT', 'API_PROXY_PORT'], 8080, { min: 1, max: 65535 });
    createProxyServer().listen(port, host, () => {
      console.error(`新闻与网文检测代理正在监听 http://${host}:${port}`);
    });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
