import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { integerEnv, loadEnvFile } from './env.mjs';
import { createMcpServer } from './mcp-app.mjs';
import { createRuntime } from './runtime.mjs';

export function providerToken(env = process.env) {
  const token = env.MCP_AUTH_TOKEN?.trim();
  if (!token) throw new Error('服务商入口需要环境变量 MCP_AUTH_TOKEN。');
  return token;
}

function bearerMatches(header, token) {
  const actual = Buffer.from(String(header || ''));
  const expected = Buffer.from(`Bearer ${token}`);
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function createProviderHttpServer({ env = process.env, token = providerToken(env), runtime = createRuntime({ env }), enableJsonResponse = false } = {}) {
  token=providerToken({MCP_AUTH_TOKEN:token});
  const httpServer = http.createServer(async (request, response) => {
    if (!bearerMatches(request.headers.authorization, token)) {
      response.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'WWW-Authenticate': 'Bearer' });
      response.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: '需要 Bearer 令牌。' } }));
      return;
    }
    if(request.url?.split('?')[0]!=='/mcp'){
      response.writeHead(404,{'Content-Type':'application/json; charset=utf-8'});
      response.end(JSON.stringify({error:{code:'NOT_FOUND',message:'MCP入口为 /mcp。'}}));return;
    }
    const mcp = createMcpServer(runtime);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse });
    response.on('close', () => {
      void transport.close();
      void mcp.close();
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(request, response);
    } catch (error) {
      if (!response.headersSent) {
        response.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: '服务处理失败。' } }));
      }
      void error;
    }
  });
  const timeout = integerEnv(env, 'MCP_HTTP_TIMEOUT_MS', 1_800_000, { min: 1_000, max: 3_600_000 });
  httpServer.requestTimeout = timeout;
  httpServer.headersTimeout = timeout;
  return httpServer;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.env.MCP_PROFILE ||= 'provider';
  loadEnvFile();
  try {
    const host = process.env.MCP_HOST || '127.0.0.1';
    const port = integerEnv(process.env, 'MCP_PORT', 8080, { min: 1, max: 65535 });
    const httpServer = createProviderHttpServer();
    httpServer.listen(port, host, () => {
      console.error(`新闻与网文检测 MCP 正在监听 http://${host}:${port}`);
    });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
