import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { scenarios } from '../src/catalog.js';
import { runTextScenario } from '../src/modules/text/service.js';
import { qualityRewriteFragments, createRewriteDraftSession, inspectRewriteProposals } from '../src/modules/text/novel-rewrite.js';
import { createTextModelClient } from '../src/modules/text/model-client.js';
const scenario = scenarios.find(item => item.id === 'novel');
const hash = text => createHash('sha256').update(text).digest('hex');
const content = '她确认了下一步计划。\n她再次重复说明刚才已经说过的计划。\n同伴收起纸笔出门。';
const start = content.indexOf('她再次'), end = content.indexOf('\n同伴');
const request = () => ({ action: 'rewrite', source: 'quality', work: { title: '水稿优化' }, chapters: [{ localId: 'c1', title: '第一章', version: 1, content, contentHash: hash(content), fragments: [{ fragmentId: 'q1', start, end, text: content.slice(start, end), label: 'padding', guidance: '删去重复解释，保留后续行动。' }] }] });

test('水稿优化使用独立任务并严格校验来源、哈希、原文与片段标签', async () => {
  let call;
  const modelClient = { async analyze(input) { call = input; return { findings: input.payload.fragments.map(item => ({ fragmentId: item.fragmentId, after: '她点头确认。', reason: '压缩重复说明。' })) }; } };
  const result = await runTextScenario(scenario, request(), { modelClient });
  assert.equal(call.task, 'novel_quality_rewrite');
  assert.match(call.payload.fragments[0].guidance, /重复解释/);
  assert.equal(result.proposals[0].before, content.slice(start, end));
  assert.equal(result.proposals[0].after, '她点头确认。');
  const stale = request(); stale.chapters[0].content += '新稿。';
  await assert.rejects(() => runTextScenario(scenario, stale, { modelClient }), error => error.code === 'STALE_REWRITE_SOURCE');
  const wrong = request(); wrong.chapters[0].fragments[0].text = '伪造证据';
  await assert.rejects(() => runTextScenario(scenario, wrong, { modelClient }), error => error.code === 'STALE_REWRITE_SOURCE');
  const ai = request(); ai.source = 'ai';
  await assert.rejects(() => runTextScenario(scenario, ai, { modelClient }), error => error.code === 'INVALID_REWRITE_FRAGMENTS');
  const wrongLabel = request(); wrongLabel.chapters[0].fragments[0].label = 'human';
  await assert.rejects(() => runTextScenario(scenario, wrongLabel, { modelClient }), error => error.code === 'INVALID_REWRITE_FRAGMENTS');
});

test('删除建议必须显式声明，允许接受和恢复但不允许删除整章', async () => {
  const modelClient = { async analyze({ payload }) { return { findings: payload.fragments.map(item => ({ fragmentId: item.fragmentId, operation: 'delete', after: '', reason: '与上一段信息重复。' })) }; } };
  const result = await runTextScenario(scenario, request(), { modelClient });
  const proposal = result.proposals[0];
  assert.equal(proposal.operation, 'delete');
  assert.equal(inspectRewriteProposals(content, [proposal])[0].valid, true);
  const session = createRewriteDraftSession(content, [proposal]);
  assert.equal(session.decide(() => true, 'accepted').content, content.slice(0, start) + content.slice(end));
  assert.equal(session.decide(() => true, 'pending').content, content);
  const entire = request(); entire.chapters[0].fragments[0] = { fragmentId: 'all', start: 0, end: content.length, text: content, label: 'padding' };
  await assert.rejects(() => runTextScenario(scenario, entire, { modelClient }), error => error.code === 'MODEL_RESPONSE_INVALID');
  const noOperation = { async analyze({ payload }) { return { findings: payload.fragments.map(item => ({ fragmentId: item.fragmentId, after: '' })) }; } };
  await assert.rejects(() => runTextScenario(scenario, request(), { modelClient: noOperation }), error => error.code === 'MODEL_RESPONSE_INVALID');
});

test('水稿证据按原文定位，重复只优化后项，重叠线索合并且伪造引用丢弃', () => {
  const text = '保留原始信息。\n重复一遍原始信息。\n结尾。';
  const one = { chapterId: 'a', paragraphIndex: 1, start: 0, end: 7, quote: '保留原始信息。' };
  const two = { chapterId: 'b', paragraphIndex: 2, start: 0, end: 9, quote: '重复一遍原始信息。' };
  const result = { findings: [{ type: 'repetition', message: '重复', suggestion: '压缩后项', references: [one, two] }, { type: 'padding', message: '冗余', references: [two] }, { type: 'padding', references: [{ ...two, quote: '并非原文' }] }] };
  assert.deepEqual(qualityRewriteFragments({ id: 'a', content: text }, result), []);
  const fragments = qualityRewriteFragments({ id: 'b', content: text }, result);
  assert.equal(fragments.length, 1);
  assert.equal(text.slice(fragments[0].start, fragments[0].end), two.quote);
});

test('实际模型请求加载改编审稿规则，技能与完整MIT许可固定版本可核对', async () => {
  const prompts = [];
  const client = createTextModelClient({ env: { TEXT_MODEL_API_KEY: 'test-only-key', TEXT_MODEL_PROVIDER: 'deepseek' }, fetchImpl: async (_url, init) => {
    prompts.push(JSON.parse(init.body).messages[0].content);
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"findings":[]}' } }] }) };
  } });
  await client.analyze({ task: 'novel_quality', payload: {} });
  await client.analyze({ task: 'novel_quality_rewrite', payload: {} });
  assert.ok(prompts.every(prompt => prompt.includes('无新增内容') && prompt.includes('作者声音')));
  assert.match(prompts[1], /operation/);
  const sources = JSON.parse(await readFile(new URL('../third_party/novel-editing/sources.json', import.meta.url), 'utf8'));
  assert.equal(sources.length, 2);
  for (const source of sources) {
    assert.equal(source.license, 'MIT'); assert.match(source.revision, /^[a-f0-9]{40}$/);
    for (const file of source.files) {
      const value = (await readFile(new URL('../' + file.vendored, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
      assert.equal(hash(value), file.sha256);
      if (file.file === 'LICENSE') assert.match(value, /copyright notice and this permission notice/);
    }
  }
});
