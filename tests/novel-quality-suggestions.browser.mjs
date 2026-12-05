import { clickNovelAction } from './helpers/novel-actions.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { chromium } from '../tmp/browser-check/node_modules/playwright/index.mjs';
import { createServer } from '../scripts/serve.mjs';
const textModelClient = { async analyze({ task, payload }) {
  if (task === 'novel_quality') return { findings: payload.paragraphs.filter(item => item.text.includes('重复说明')).map(item => ({ type: 'padding', severity: 'warning', message: '已确认的信息被重复解释。', suggestion: '压缩重复说明，保留人物决定。', confidence: .9, evidence: [{ paragraphId: item.paragraphId, quote: item.text }] })) };
  if(task==='novel_quality_rewrite'&&payload.workTitle.includes('删除'))return {findings:payload.fragments.map(item=>({fragmentId:item.fragmentId,operation:'delete',after:'',reason:'删除重复解释。'}))};
  return { findings: payload.fragments.map(item => ({ fragmentId: item.fragmentId, after: task === 'novel_quality_rewrite' ? '她确认行动计划，把记录交给同伴。' : item.before.replace('重复说明', '反复核对') + '她核对后继续前行。', reason: '保留人物决定，压缩重复表达。' })) };
} };
const egteClient = { modelVersion: 'quality-ui-fixture', thresholds: { humanMax: .5, aiMin: .8, dominanceMin: .6 }, async analyze({ segments }) {
  return segments.map(item => ({ segmentId: item.segmentId, status: 'success', aiScore: .88, predictedLabel: 1, documentTokens: 60 }));
} };
const server = createServer({ dist: process.argv.includes('--dist'), textModelClient, egteClient }); server.listen(0, '127.0.0.1'); await once(server, 'listening');
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
const screenshots = 'output/novel-editor-polish-20261205';
await mkdir(screenshots, { recursive: true });
try {
  for (const mode of ['quality-only', 'quality-delete', 'ai-pending', 'shared-conflict']) {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } }), errors = [], calls = [], originals = new Map();
    page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(error.message));
    let releaseAI; const aiGate = new Promise(resolve => { releaseAI = resolve; });
    await page.route('**/api/v1/text/novel', async route => {
      const payload = route.request().postDataJSON(); calls.push(payload);
      if (mode === 'ai-pending' && payload.action === 'analyze' && payload.checks.includes('ai-risk')) await aiGate;
      await route.continue();
    });
    const quality = page.locator('[data-result-service-panel="quality"]'), ai = page.locator('[data-result-service-panel="ai-risk"]');
    const qPanel = page.locator('[data-quality-rewrite-panel]'), aPanel = page.locator('[data-rewrite-panel]');
    const qGroup = title => qPanel.locator('.novel-rewrite-chapter').filter({ has: page.locator('header strong', { hasText: title }) });
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}/#/text/novel`);
      for (const title of ['甲章', '乙章']) {
        const content = `${title}的她走进院落，逐一核对昨夜留下的记录，向负责值班的同伴确认每个人的去向，随后把新发现的线索按时间顺序整理清楚，准备在天亮之前查明事情的原因。\n${title}的她开始重复说明已经确认过的行动计划，向同伴再次解释相同的安排，又把此前说清楚的每个步骤从头重复了一遍，没有增加新的线索或人物决定。`;
        originals.set(title, content);
        await page.getByLabel('作品名称 *').fill(mode==='quality-delete'?'水稿删除验证':'水稿建议验证'); await page.getByLabel('章节名称 *').fill(title); await page.getByLabel('章节正文', { exact: true }).fill(content);
        await page.getByRole('button', { name: '添加章节', exact: true }).click();
      }
      await page.getByRole('tab', { name: '章节检测', exact: true }).click();
      if (['quality-only','quality-delete'].includes(mode)) await page.getByRole('checkbox', { name: /章节疑似AI风险/ }).uncheck();
      await page.getByRole('button', { name: '检测已选章节' }).click();
      if (!['quality-only','quality-delete'].includes(mode)) await page.getByRole('tab', { name: '重复与水稿', exact: true }).click();
      await quality.getByRole('tab', { name: '优化建议', exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('[data-quality-rewrite-panel] [data-rewrite-generate]').disabled);
      if (mode === 'ai-pending') assert.equal(await ai.getAttribute('data-service-state'), 'running');
      await quality.getByRole('button', { name: '生成优化建议', exact: true }).click();
      await qPanel.locator('.novel-rewrite-proposal').first().waitFor();
      assert.equal(calls.find(item => item.action === 'rewrite').source, 'quality');
      assert.equal(await qPanel.locator('.novel-rewrite-proposal').count(), 2);
      const first = qGroup('甲章').locator('.novel-rewrite-proposal').first();
      await first.getByRole('button', { name: '定位', exact: true }).click();
      assert.match(await quality.getByLabel('编辑正文：甲章', { exact: true }).evaluate(node => node.value.slice(node.selectionStart, node.selectionEnd)), /重复说明/);
      if (mode === 'quality-only') {
        await qPanel.evaluate(node => { node.parentElement.scrollTop = 0; });
        await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
        await quality.locator('.text-review-workspace').screenshot({ path: `${screenshots}/quality-desktop${process.argv.includes('--dist') ? '-dist' : ''}.png` });
      }

      if (mode === 'shared-conflict') {
        await page.locator('[data-result-status]').filter({ hasText: /^已完成$/ }).waitFor();
        await page.getByRole('tab', { name: 'AI内容分析', exact: true }).click();
        await ai.getByRole('tab', { name: '修改建议', exact: true }).click();
        await ai.getByRole('button', { name: '生成改写建议', exact: true }).click();
        await aPanel.locator('.novel-rewrite-proposal').first().waitFor();
        await clickNovelAction(aPanel.getByRole('button', { name: '接受全部选中章节', exact: true, includeHidden: true }));
        await page.getByRole('tab', { name: '全文', exact: true }).click();
        const acceptedAI = await ai.getByLabel('编辑正文：甲章', { exact: true }).inputValue();
        await page.getByRole('tab', { name: '重复与水稿', exact: true }).click();
        await first.getByRole('button', { name: '接受', exact: true }).click();
        assert.equal(await quality.getByLabel('编辑正文：甲章', { exact: true }).inputValue(), acceptedAI);
        assert.match(await qPanel.locator('[data-rewrite-status]').innerText(), /手动编辑|保留/);
      } else {
        await first.getByRole('button', { name: '接受', exact: true }).click();
        assert.equal(await first.getByRole('button', { name: '已接受', exact: true }).isDisabled(), true);
        const modified = await quality.getByLabel('编辑正文：甲章', { exact: true }).inputValue();
        if(mode==='quality-delete')assert.doesNotMatch(modified,/重复说明/);else assert.match(modified, /她确认行动计划/);
        await clickNovelAction(first.getByRole('button', { name: '隐藏', exact: true, includeHidden: true }));
        assert.equal(await qGroup('甲章').locator('.novel-rewrite-proposal').count(), 0);
        if (mode === 'ai-pending') { releaseAI(); await page.locator('[data-result-status]').filter({ hasText: /^已完成$/ }).waitFor(); }
        assert.equal(await quality.getByLabel('编辑正文：甲章', { exact: true }).inputValue(), modified);
        await clickNovelAction(qGroup('甲章').getByRole('button', { name: '恢复本章隐藏建议', exact: true, includeHidden: true }));
        assert.equal(await first.getByRole('button', { name: '已接受', exact: true }).isDisabled(), true);
        await clickNovelAction(first.getByRole('button', { name: '恢复', exact: true, includeHidden: true }));
        assert.equal(await quality.getByLabel('编辑正文：甲章', { exact: true }).inputValue(), originals.get('甲章'));
        await clickNovelAction(qGroup('乙章').getByRole('button', { name: '隐藏', exact: true, includeHidden: true }));
        await clickNovelAction(qPanel.getByRole('button', { name: '接受全部选中章节', exact: true, includeHidden: true }));
        await page.getByRole('tab', { name: '全文', exact: true }).click();
        assert.equal(await quality.getByLabel('编辑正文：乙章', { exact: true }).inputValue(), originals.get('乙章'));
        await clickNovelAction(qPanel.getByRole('button', { name: '恢复隐藏建议', exact: true, includeHidden: true }));
        await clickNovelAction(qPanel.getByRole('button', { name: '撤回全部已接受建议', exact: true, includeHidden: true }));
        assert.equal(await quality.getByLabel('编辑正文：甲章', { exact: true }).inputValue(), originals.get('甲章'));
        await first.getByRole('button', { name: '接受', exact: true }).click();
        await quality.getByRole('button', { name: '开始检测', exact: true }).click();
        await page.locator('[data-result-status]').filter({ hasText: /^已完成$/ }).waitFor();
        assert.equal(await page.locator('.novel-version-chapter').first().locator('article').count(), 2);
        assert.equal(await page.locator('.novel-version-chapter').nth(1).locator('article').count(), 1);
      }
      await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      assert.deepEqual(errors, []);
      console.log(`${mode}: quality suggestions, shared drafts, acceptance/location/hide/restore and version handling passed.`);
    } finally { releaseAI(); await page.close(); }
  }
} finally { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
