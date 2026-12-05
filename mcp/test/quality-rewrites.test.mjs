import assert from 'node:assert/strict';
import test from 'node:test';
import { createRuntime, contentHash } from '../src/runtime.mjs';
import { callTool } from '../src/mcp/tools.mjs';
import { qualityRewriteFragments } from '../src/mcp/quality-rewrites.mjs';
import { integrateSharedTools, integrateSharedApp } from '../deploy/shared-extension.mjs';

const repeated = '他又把同一句话从头到尾说了一遍，内容没有增加，仍然只是把已经解释过的事情重新解释。';
const content = `他把车票收进口袋，向站台入口走去。🚉\n\n${repeated}\n\n${repeated}\n\n值班员拿着记录簿出来，告诉他末班车已经取消。`;

function fixture({ empty = false } = {}) {
  const tasks = [];
  let aiCalls = 0;
  const runtime = createRuntime({
    env: { TEXT_IMPORT_PARSER_ENABLED: '0' }, pageRequest: null,
    fetchImpl: async () => { throw new Error('External requests forbidden'); },
    egteClient: { async analyze() { aiCalls++; throw new Error('Quality tools must not invoke AI detection'); } },
    modelClient: { configured: true, async analyze({ task, payload }) {
      tasks.push(task);
      if (task === 'novel_quality') {
        const paragraph = payload.paragraphs[2];
        return { findings: empty ? [] : [{ type: 'padding', message: '重复解释没有新信息。', suggestion: '精简重复解释。', evidence: [{ paragraphId: paragraph.paragraphId, quote: repeated.slice(0, 20) }] }] };
      }
      assert.equal(task, 'novel_quality_rewrite');
      return { findings: payload.fragments.map(fragment => ({ fragmentId: fragment.fragmentId, operation: 'delete', after: '', reason: '前文已经完整交代相同信息。' })) };
    } },
  });
  return { runtime, tasks, aiCalls: () => aiCalls };
}

test('水稿检测返回本章哈希和绝对位置片段，可直接生成删除建议且无需AI检测', async () => {
  const f = fixture();
  const chapters = [{ id: ' c1 ', title: '一章', content }];
  const original = structuredClone(chapters);
  const report = await callTool(f.runtime, 'novel_detect_quality', { workTitle: '作品', chapters });
  assert.equal(report.isError, undefined);
  const chapter = report.structuredContent.quality.chapterResults[0];
  assert.equal(chapter.chapterId, 'c1');
  assert.equal(chapter.contentHash, contentHash(content));
  assert.equal(chapter.fragments.length, 1);
  const fragment = chapter.fragments[0];
  assert.equal(fragment.start, content.lastIndexOf(repeated));
  assert.equal(fragment.text, repeated);
  assert.equal(content.slice(fragment.start, fragment.end), fragment.text);
  assert.ok(fragment.guidance.includes('精简'));
  const rewritten = await callTool(f.runtime, 'novel_suggest_quality_rewrites', {
    workTitle: '作品', chapters: [{ id: chapter.chapterId, title: '一章', content, contentHash: chapter.contentHash, fragments: chapter.fragments }],
  });
  assert.equal(rewritten.isError, undefined);
  assert.equal(rewritten.structuredContent.proposals[0].operation, 'delete');
  assert.equal(rewritten.structuredContent.proposals[0].after, '');
  assert.deepEqual(chapters, original);
  assert.deepEqual(f.tasks, ['novel_quality', 'novel_quality_rewrite']);
  assert.equal(f.aiCalls(), 0);
});

test('水稿证据按章回查，保留首处重复，拒绝错误原文和越界位置', () => {
  const reference = { chapterId: 'c1', paragraphIndex: 2, start: 0, end: repeated.length, quote: repeated };
  const report = { findings: [
    { type: 'repetition', message: '重复', references: [reference, { ...reference, paragraphIndex: 3 }] },
    { type: 'padding', references: [{ ...reference, quote: '不在原文中' }] },
    { type: 'padding', references: [{ ...reference, start: -1 }] },
    { type: 'padding', references: [{ ...reference, chapterId: 'another-chapter' }] },
    { type: 'ai', references: [reference] },
  ] };
  const fragments = qualityRewriteFragments({ id: 'c1', content }, report);
  assert.equal(fragments.length, 1);
  assert.equal(fragments[0].start, content.lastIndexOf(repeated));
  assert.equal(fragments[0].label, 'repetition');
});

test('缺失哈希、正文变化、错误标签及重叠片段不会调用水稿改写模型', async () => {
  const f = fixture();
  const fragment = { start: 0, end: 5, text: content.slice(0, 5), label: 'padding' };
  const chapter = { id: 'c1', title: '一章', content, contentHash: contentHash(content), fragments: [fragment] };
  const cases = [
    [{ ...chapter, contentHash: undefined }, 'REWRITE_SOURCE_REQUIRED'],
    [{ ...chapter, content: content + '修改' }, 'STALE_REWRITE_SOURCE'],
    [{ ...chapter, fragments: [{ ...fragment, label: 'ai' }] }, 'INVALID_REWRITE_FRAGMENTS'],
    [{ ...chapter, fragments: [fragment, { ...fragment, fragmentId: 'another' }] }, 'INVALID_REWRITE_FRAGMENTS'],
    [{ ...chapter, fragments: [{ ...fragment, text: '错误原文' }] }, 'STALE_REWRITE_SOURCE'],
    [{ ...chapter, fragments: [] }, 'NO_REWRITE_FRAGMENTS'],
  ];
  for (const [source, code] of cases) {
    const result = await callTool(f.runtime, 'novel_suggest_quality_rewrites', { workTitle: '作品', chapters: [source] });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.error.code, code);
  }
  assert.deepEqual(f.tasks, []);
});

test('没有问题的章节仍返回本章哈希和空片段，不制造优化依据', async () => {
  const f = fixture({ empty: true });
  const text = '值班员核对完车票后关上窗口。陈舟将行李搬到长椅旁，等待下一班列车。';
  const report = await callTool(f.runtime, 'novel_detect_quality', { workTitle: '作品', chapters: [{ title: '一章', content: text }] });
  const chapter = report.structuredContent.quality.chapterResults[0];
  assert.equal(chapter.contentHash, contentHash(text));
  assert.deepEqual(chapter.fragments, []);
  assert.equal(f.aiCalls(), 0);
});

test('共享服务仅新增工具使用专用模型Key和模型，不改变原模型配置', async () => {
  const env = { TEXT_MODEL_PROVIDER: 'deepseek', TEXT_MODEL_API_KEY: 'original-model-key', TEXT_MODEL_NAME: 'original-model',
    SERVICE_QUALITY_MODEL_API_KEY: 'quality-only-key', SERVICE_QUALITY_MODEL_NAME: 'quality-model', SERVICE_QUALITY_MODEL_API_URL: 'https://api.deepseek.com/chat/completions' };
  let oldModelCalls = 0, newModelCalls = 0;
  const runtime = createRuntime({ env, egteClient: {}, pageRequest: null,
    modelClient: { configured: true, async analyze() { oldModelCalls++; throw new Error('Old model must not handle new tool'); } },
    fetchImpl: async (url, options) => {
      assert.equal(String(url), 'https://api.deepseek.com/chat/completions');
      assert.equal(options.headers.Authorization, 'Bearer quality-only-key');
      const body = JSON.parse(options.body); assert.equal(body.model, 'quality-model');
      const input = JSON.parse(body.messages.at(-1).content); newModelCalls++;
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ findings: input.fragments.map(f => ({ fragmentId: f.fragmentId, after: '他核对完车票后离开站台。', reason: '精简重复表达。' })) }) } }] }), { headers: { 'Content-Type': 'application/json' } });
    },
  });
  const result = await callTool(runtime, 'novel_suggest_quality_rewrites', { workTitle: '作品', chapters: [{ title: '一章', content, contentHash: contentHash(content), fragments: [{ start: 0, end: 5, text: content.slice(0, 5), label: 'padding' }] }] });
  assert.equal(result.isError, undefined); assert.equal(oldModelCalls, 0); assert.equal(newModelCalls, 1);
  assert.equal(env.TEXT_MODEL_API_KEY, 'original-model-key'); assert.equal(env.TEXT_MODEL_NAME, 'original-model');
});

test('共享入口适配只修改质量结果并追加第九工具，拒绝二次覆盖或未知入口', () => {
  const tools = "const handlers = {};\n    return toolSuccess(presentAnalysis(result, { section: 'quality' }));\nexport async function callTool(runtime, name, args = {}) {\n}";
  const patched = integrateSharedTools(tools);
  assert.ok(patched.includes('toolDefinitions.push'));
  assert.ok(patched.includes('handlers.novel_suggest_quality_rewrites'));
  assert.ok(patched.includes('attachQualityRewriteSources'));
  assert.throws(() => integrateSharedTools(patched), /已经接入/);
  assert.throws(() => integrateSharedTools('unrelated service'), /源码与预期不符/);
  assert.ok(integrateSharedApp('export function createMcpServer(runtime) {\n}').includes('inputShapes.novel_suggest_quality_rewrites'));
});
