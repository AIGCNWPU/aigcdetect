import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { requiredToken } from '../src/env.mjs';
import { createLimiter } from '../src/limit.mjs';
import { callTool, toolDefinitions } from '../src/mcp/tools.mjs';
import { createProxyServer } from '../src/proxy.mjs';
import { createRuntime } from '../src/runtime.mjs';
import { createHttpServer } from '../src/http.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const article = '这是一段用于检测的新闻正文，后面再写一句完整的话，保证可以评分。记者走访了当地多家企业，并向有关部门核实了本次调整的具体时间和实施范围，相关结果将在后续报道中持续更新。';
const secret = 'secret-key-should-not-leak';
const token = 'test-token';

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
    TEXT_MODEL_PROVIDER: 'deepseek',
    TEXT_MODEL_API_KEY: secret,
    TEXT_MODEL_API_URL: 'https://api.deepseek.com/chat/completions',
    EGTE_API_URL: 'http://127.0.0.1:8012/api/v1/infer/batch',
    SERVICE_AUTH_TOKEN: token,
    ...overrides.env,
  };
  return createRuntime({
    env,
    fetchImpl: async () => { throw new Error('offline'); },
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

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function post(port, urlPath, body, headers = {}) {
  return fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers },
    body: body === undefined ? '{}' : typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('目录内不引用仓库其他源码', async () => {
  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.name === 'node_modules') continue;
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

test('旧令牌名称仍然有效', () => {
  assert.equal(requiredToken({ API_AUTH_TOKEN: 'legacy-api' }), 'legacy-api');
  assert.equal(requiredToken({ MCP_AUTH_TOKEN: 'legacy-mcp' }), 'legacy-mcp');
});

test('MCP 工具与 HTTP 检测共用编排', async () => {
  assert.equal(toolDefinitions.length, 8);
  const runtime = runtimeFor();
  const toolResult = await callTool(runtime, 'news_detect_ai', { title: '稿件', content: article });
  assert.equal(toolResult.structuredContent.aiRisk.documentScore.label, 'ai');
  assert.equal(toolResult.structuredContent.aiRisk.findings, undefined);
  assert.match(toolResult.content[0].text, /未校准/);
  const server = createHttpServer({ token, runtime });
  const port = await listen(server);
  try {
    const denied = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST' });
    assert.equal(denied.status, 401);
    const stream = await fetch(`http://127.0.0.1:${port}/mcp`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(stream.status, 405);
    const detected = await post(port, '/api/v1/text/news', { action: 'analyze', material: { title: '稿件', content: article }, checks: ['ai-risk'] });
    const body = await detected.json();
    assert.equal(detected.status, 200);
    assert.equal(body.data.aiRisk.documentScore.label, 'ai');
    assert.equal(JSON.stringify(body).includes(secret), false);
    const initialized = await post(port, '/mcp', {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
    }, { accept: 'application/json, text/event-stream' });
    const mcpBody = await initialized.json();
    assert.equal(mcpBody.result.serverInfo.name, 'aigcdetect-text');
  } finally {
    server.close();
  }
});

test('八个单项接口与 MCP 对应，综合入口仍可用', async () => {
  let modelCalls = 0;
  let egteCalls = 0;
  const server = createHttpServer({ token, runtime: runtimeFor({
    importNews: async () => ({ title: '新闻', extractionStatus: 'complete', completeness: 'complete' }),
    importNovel: async () => ({ workTitle: '作品', title: '第一章', extractionStatus: 'complete', completeness: 'complete' }),
    egteClient: egteClient(async ({ segments }) => {
      egteCalls += 1;
      return segments.map(segment => ({ segmentId: segment.segmentId, status: 'success', aiScore: 0.91, predictedLabel: 1, documentTokens: 12 }));
    }),
    modelClient: { configured: true, async analyze() { modelCalls += 1; return { findings: [] }; } },
  }) });
  const port = await listen(server);
  try {
    assert.equal((await post(port, '/api/v1/text/academic', {})).status, 404);
    const status = await fetch(`http://127.0.0.1:${port}/api/v1/text/status`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(status.status, 200);
    assert.equal((await status.json()).data.model.configured, true);
    assert.equal((await (await post(port, '/api/v1/text/news/import', { url: 'https://news.example.com/a' })).json()).data.title, '新闻');
    const newsAi = await post(port, '/api/v1/text/news/ai-risk', { material: { title: '稿件', content: article }, checks: ['proofreading'] });
    assert.equal((await newsAi.json()).data.aiRisk.documentScore.label, 'ai');
    assert.equal(modelCalls, 0);
    const proofreading = await post(port, '/api/v1/text/news/proofreading', { material: { title: '稿件', content: article } });
    assert.equal((await proofreading.json()).data.proofreading.totalStages, 6);
    assert.equal((await (await post(port, '/api/v1/text/novel/import', { url: 'https://book.example.com/1' })).json()).data.title, '第一章');
    const novelAi = await post(port, '/api/v1/text/novel/ai-risk', { work: { title: '作品' }, chapters: [{ title: '第一章', content: article }] });
    const novelAiBody = await novelAi.json();
    assert.equal(novelAiBody.data.aiRisk.chapterResults[0].contentHash, createHash('sha256').update(article, 'utf8').digest('hex'));
    const quality = await post(port, '/api/v1/text/novel/quality', { work: { title: '作品' }, chapters: [{ title: '第一章', content: article }] });
    assert.equal((await quality.json()).data.coverage.crossChapter, 'not-available');
    const rewrite = await post(port, '/api/v1/text/novel/rewrite', {
      work: { title: '作品' },
      chapters: [{ title: '第一章', content: article, contentHash: 'outdated', fragments: [{ start: 0, end: 4, text: article.slice(0, 4), label: 'ai' }] }],
    });
    assert.equal(rewrite.status, 409);
    const novel = await post(port, '/api/v1/text/novel', {
      action: 'analyze', work: { title: '作品' }, chapters: [{ title: '第一章', content: article }], checks: ['repetition', 'padding'],
    });
    assert.equal((await novel.json()).data.coverage.crossChapter, 'not-available');
    assert.ok(egteCalls > 0);
  } finally {
    server.close();
  }
});

test('队列满时返回繁忙', async () => {
  let release;
  const runtime = runtimeFor({
    limiters: {
      egte: createLimiter({ concurrency: 1, queueLength: 0, waitMs: 20 }),
      model: createLimiter({ concurrency: 1, queueLength: 0, waitMs: 20 }),
      import: createLimiter({ concurrency: 1, queueLength: 0, waitMs: 20 }),
    },
    egteClient: egteClient(() => new Promise(resolve => { release = resolve; })),
  });
  const server = createHttpServer({ token, runtime });
  const port = await listen(server);
  try {
    const first = post(port, '/api/v1/text/news', { action: 'analyze', material: { title: '稿件', content: article }, checks: ['ai-risk'] });
    await new Promise(resolve => setTimeout(resolve, 30));
    const mcp = await callTool(runtime, 'news_detect_ai', { title: '稿件', content: article });
    assert.equal(mcp.isError, true);
    assert.equal(mcp.structuredContent.error.code, 'BUSY');
    const second = await post(port, '/api/v1/text/news', { action: 'analyze', material: { title: '稿件', content: article }, checks: ['ai-risk'] });
    assert.equal(second.status, 429);
    assert.equal((await second.json()).error.code, 'BUSY');
    release([]);
    await first.catch(() => {});
  } finally {
    server.close();
  }
});

test('正文变化时改写被拒绝且不调用模型', async () => {
  let called = false;
  const server = createHttpServer({ token, runtime: runtimeFor({
    modelClient: { configured: true, async analyze() { called = true; return { findings: [] }; } },
  }) });
  const port = await listen(server);
  try {
    const response = await post(port, '/api/v1/text/novel', {
      action: 'rewrite',
      work: { title: '作品' },
      chapters: [{ title: '第一章', content: article, contentHash: 'outdated', fragments: [{ start: 0, end: 4, text: article.slice(0, 4), label: 'ai' }] }],
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'STALE_REWRITE_SOURCE');
    assert.equal(called, false);
  } finally {
    server.close();
  }
});

test('代理只放行业务接口和 MCP', async () => {
  const api = createHttpServer({ token, runtime: runtimeFor({
    importNews: async () => ({ title: '新闻', extractionStatus: 'complete', completeness: 'complete' }),
  }) });
  const apiPort = await listen(api);
  const proxy = createProxyServer({ token, upstream: `http://127.0.0.1:${apiPort}`, maxConnections: 10, maxBytes: 1024, timeoutMs: 5000 });
  const port = await listen(proxy);
  try {
    assert.equal((await post(port, '/api/v1/health', {})).status, 404);
    const status = await fetch(`http://127.0.0.1:${port}/api/v1/text/status`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(status.status, 200);
    const denied = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(denied.status, 401);
    const declared = await new Promise((resolve, reject) => {
      const req = httpRequest({ hostname: '127.0.0.1', port, method: 'POST', path: '/api/v1/text/news/import', headers: { authorization: `Bearer ${token}`, 'content-length': 9_000_000 } }, response => {
        response.resume();
        resolve(response.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(declared, 413);
    const forwarded = await post(port, '/api/v1/text/news/import', { url: 'https://news.example.com/a' });
    assert.equal((await forwarded.json()).data.title, '新闻');
    const mcp = await post(port, '/mcp', {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
    }, { accept: 'application/json, text/event-stream' });
    assert.equal((await mcp.json()).result.serverInfo.name, 'aigcdetect-text');
  } finally {
    proxy.close();
    api.close();
  }
});


test('REST 保留五十有效字门槛，不以标点和表情补数', async () => {
  let calls = 0;
  const server = createHttpServer({ token, runtime: runtimeFor({ egteClient: egteClient(async ({segments}) => {
    calls++;
    return segments.map(segment => ({segmentId:segment.segmentId,status:'success',aiScore:.91,predictedLabel:1}));
  }) }) });
  const port = await listen(server);
  try {
    for (const content of ['甲'.repeat(49)+'！😀'.repeat(40), '甲'.repeat(50)]) {
      const response = await post(port, '/api/v1/text/news/ai-risk', {material:{title:'门槛检查',content}});
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.data.aiRisk.documentScore.label, content.startsWith('甲'.repeat(50)) ? 'ai' : 'unscored');
    }
    assert.equal(calls, 1);
  } finally { server.close(); }
});

test('REST 水稿优化保留来源、删除和哈希防串稿，未知错误不回显详情', async () => {
  const content = '她确认了下一步计划。\n她再次重复说明刚才已经说过的计划。\n同伴收起纸笔出门。';
  const start = content.indexOf('她再次'), end = content.indexOf('\n同伴');
  let calls = 0;
  const runtime = runtimeFor({modelClient:{configured:true,async analyze({task,payload}) {
    calls++; assert.equal(task,'novel_quality_rewrite');
    return {findings:payload.fragments.map(f => ({fragmentId:f.fragmentId,operation:'delete',after:'',reason:'删去重复解释。'}))};
  }},importNews:async()=>{throw Object.assign(new Error(secret),{details:{internal:secret}});} });
  const server = createHttpServer({token,runtime}), port = await listen(server);
  const payload = {source:'quality',work:{title:'水稿优化'},chapters:[{localId:'c1',title:'第一章',content,contentHash:createHash('sha256').update(content).digest('hex'),fragments:[{fragmentId:'q1',start,end,text:content.slice(start,end),label:'padding'}]}]};
  try {
    const response = await post(port,'/api/v1/text/novel/rewrite',payload);
    assert.equal(response.status,200);
    const result = (await response.json()).data;
    assert.equal(result.proposals[0].operation,'delete');
    assert.equal(result.proposals[0].before,content.slice(start,end));
    assert.equal(result.proposals[0].after,'');
    payload.chapters[0].content += '新稿。';
    assert.equal((await post(port,'/api/v1/text/novel/rewrite',payload)).status,409);
    assert.equal(calls,1);
    const error = await post(port,'/api/v1/text/news/import',{url:'https://news.example/a'});
    assert.equal(error.status,500);
    assert.equal((await error.text()).includes(secret),false);
  } finally { server.close(); }
});
