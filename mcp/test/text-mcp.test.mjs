import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createLimiter } from '../src/limit.mjs';
import { createMcpServer } from '../src/mcp-app.mjs';
import { createProviderHttpServer, providerToken } from '../src/http.mjs';
import { createOutboundFetch, shouldBypassProxy } from '../src/outbound.mjs';
import { contentHash, createRuntime } from '../src/runtime.mjs';
import { callTool, toolDefinitions } from '../src/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const article = '这是一段用于检测的新闻正文，长度已经超过五十个有效字符。后面再写一句完整的话，并且补充事件背景与相关信息，保证可以验证检测链路和结果返回。';
const secret = 'secret-key-should-not-leak';

function egteClient(analyze) {
  return {
    modelVersion: 'test-model',
    thresholds: { humanMax: 0.5, aiMin: 0.8, dominanceMin: 0.6 },
    endpoint: new URL('http://127.0.0.1:8012/api/v1/infer/batch'),
    analyze,
  };
}

function runtimeFor(overrides = {}) {
  const env = {
    MCP_PROFILE: 'local',
    TEXT_MODEL_PROVIDER: 'deepseek',
    TEXT_MODEL_API_KEY: secret,
    TEXT_MODEL_API_URL: 'https://api.deepseek.com/chat/completions',
    EGTE_API_URL: 'http://127.0.0.1:8012/api/v1/infer/batch',
    ...overrides.env,
  };
  return createRuntime({
    env,
    fetchImpl: overrides.fetchImpl || (async () => { throw new Error('offline'); }),
    egteClient: overrides.egteClient || egteClient(async ({ segments }) => segments.map(segment => ({
      segmentId: segment.segmentId, status: 'success', aiScore: 0.91, predictedLabel: 1, documentTokens: 12,
    }))),
    modelClient: overrides.modelClient || { configured: true, async analyze() { return { findings: [] }; } },
    limiters: overrides.limiters,
    importNews: overrides.importNews,
    importNovel: overrides.importNovel,
    pageRequest: null,
  });
}

test('原八工具保持名称并增加独立水稿优化工具', () => {
  assert.deepEqual(toolDefinitions.map(tool => tool.name), [
    'text_service_status', 'news_import_article', 'news_detect_ai', 'news_proofread',
    'novel_import_chapter', 'novel_detect_ai', 'novel_detect_quality', 'novel_suggest_rewrites',
    'novel_suggest_quality_rewrites',
  ]);
  createMcpServer(runtimeFor());
});

test('目录内不引用仓库其他源码', async () => {
  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) files.push(...await walk(full));
      else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) files.push(full);
    }
    return files;
  }
  const files = await walk(path.join(root, 'src'));
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    assert.equal(/from\s+['"][^'"]*(?:src\/modules|scripts\/|services\/)/u.test(source), false, file);
  }
});

test('外网请求走代理，本机算法地址不走代理', async () => {
  const env = { HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '' };
  assert.equal(shouldBypassProxy('http://127.0.0.1:8012/health', env), true);
  assert.equal(shouldBypassProxy('http://10.0.0.8/health', env), true);
  assert.equal(shouldBypassProxy('https://api.deepseek.com/chat/completions', env), false);
  assert.equal(shouldBypassProxy('https://api.deepseek.com/chat/completions', { ...env, NO_PROXY: 'deepseek.com' }), true);
  const calls = [];
  const outbound = createOutboundFetch(env, {
    fetchImpl: async input => { calls.push(`direct ${input}`); return { ok: true }; },
    proxiedFetch: async input => { calls.push(`proxy ${input}`); return { ok: true }; },
  });
  await outbound('http://127.0.0.1:8013/health');
  await outbound('https://news.example.com/a');
  assert.deepEqual(calls, ['direct http://127.0.0.1:8013/health', 'proxy https://news.example.com/a']);
});

test('队列满时返回繁忙', async () => {
  const limiter = createLimiter({ concurrency: 1, queueLength: 0, waitMs: 20 });
  let release;
  const first = limiter(() => new Promise(resolve => { release = resolve; }));
  const second = await callTool(runtimeFor({
    limiters: { egte: limiter, model: limiter, import: limiter },
    egteClient: egteClient(() => new Promise(() => {})),
  }), 'news_detect_ai', { title: '稿件', content: article }).catch(error => error);
  assert.equal(second.structuredContent.error.code, 'BUSY');
  release();
  await first;
});

test('新闻 AI 检测在未提交切句时返回精简结果且不含密钥', async () => {
  const result = await callTool(runtimeFor(), 'news_detect_ai', { title: '稿件', content: article });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.aiRisk.findings, undefined);
  assert.ok(result.structuredContent.aiRisk.fragments.length > 0);
  assert.equal(result.structuredContent.aiRisk.documentScore.label, 'ai');
  assert.match(result.content[0].text, /未校准/);
  assert.equal(JSON.stringify(result).includes(secret), false);
  const full = await callTool(runtimeFor(), 'news_detect_ai', { title: '稿件', content: article, detail: 'full' });
  assert.ok(full.structuredContent.aiRisk.findings.length > 0);
});

test('新闻审校保留有原文依据的问题', async () => {
  const result = await callTool(runtimeFor({
    modelClient: {
      configured: true,
      async analyze() {
        return { findings: [{ paragraphId: 'news-p-0001', quote: '这是一段用于检测的新闻正文', type: '错别字和漏字赘字', severity: 'warning', message: '表述可以更准确。', suggestion: '改为更准确的表述。', confidence: 0.8 }] };
      },
    },
  }), 'news_proofread', { title: '稿件', content: article });
  assert.equal(result.structuredContent.proofreading.issues.length, 1);
  assert.equal(result.structuredContent.proofreading.issues[0].originalText, '这是一段用于检测的新闻正文');
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test('无效新闻链接返回导入错误码', async () => {
  const result = await callTool(runtimeFor(), 'news_import_article', { url: 'not-a-url' });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.error.code, 'INVALID_URL');
});

test('小说 AI 检测按章返回可交给改写的内容哈希', async () => {
  const result = await callTool(runtimeFor(), 'novel_detect_ai', {
    workTitle: '作品',
    chapters: [{ id: 'c1', title: '第一章', content: article }],
  });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.aiRisk.chapters[0].contentHash, contentHash(article));
  assert.equal(result.structuredContent.aiRisk.findings, undefined);
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test('单章小说质量检测不表示已做跨章比较', async () => {
  const result = await callTool(runtimeFor({
    modelClient: { configured: true, async analyze() { return { findings: [] }; } },
  }), 'novel_detect_quality', { workTitle: '作品', chapters: [{ title: '第一章', content: article }] });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.coverage.crossChapter, 'not-available');
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test('正文变化时不生成改写建议', async () => {
  let called = false;
  const result = await callTool(runtimeFor({
    modelClient: { configured: true, async analyze() { called = true; return { findings: [] }; } },
  }), 'novel_suggest_rewrites', {
    workTitle: '作品',
    chapters: [{
      title: '第一章',
      content: article,
      contentHash: 'outdated',
      fragments: [{ start: 0, end: 4, text: article.slice(0, 4), label: 'ai' }],
    }],
  });
  assert.equal(result.structuredContent.error.code, 'STALE_REWRITE_SOURCE');
  assert.equal(called, false);
});

test('服务商入口没有令牌时拒绝启动', () => {
  assert.throws(() => providerToken({}), /MCP_AUTH_TOKEN/);
});

test('服务商 HTTP 入口校验 Bearer', async () => {
  const server = createProviderHttpServer({
    env: { MCP_PROFILE: 'provider', MCP_AUTH_TOKEN: 'token-value', MCP_HTTP_TIMEOUT_MS: '5000' },
    runtime: runtimeFor(),
    enableJsonResponse: true,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  try {
    const denied = await fetch(`http://127.0.0.1:${port}/mcp`);
    assert.equal(denied.status, 401);
    const allowed = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-value',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
      }),
    });
    assert.notEqual(allowed.status, 401);
    const body = await allowed.json();
    assert.equal(body.result.serverInfo.name, 'aigcdetect-text');
  } finally {
    server.close();
  }
});
