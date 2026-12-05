import { clickNovelAction } from './helpers/novel-actions.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from '../tmp/browser-check/node_modules/playwright/index.mjs';
import { createServer } from '../scripts/serve.mjs';

const text = '她走进院落，逐一核对昨夜留下的记录，向负责值班的同伴确认每个人的去向，随后把新发现的线索按时间顺序整理清楚，准备在天亮之前查明事情的原因。';
const textModelClient = { async analyze({ task, payload }) {
  return { findings: task === 'novel_rewrite' ? payload.fragments.map(item => ({ fragmentId: item.fragmentId, after: `${item.before}她将记录交给同伴。`, reason: '保留情节。' })) : [] };
} };
const egteClient = { modelVersion: 'ai-ready-fixture', thresholds: { humanMax: .5, aiMin: .8, dominanceMin: .6 }, async analyze({ segments }) {
  return segments.map(item => ({ segmentId: item.segmentId, status: 'success', aiScore: .88, predictedLabel: 1, documentTokens: 60 }));
} };
const server = createServer({ dist: process.argv.includes('--dist'), textModelClient, egteClient });
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
const gate = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
try {
  for (const mode of ['quality-pending', 'rewrite-pending', 'quality-retry', 'quality-first']) {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1050 } });
    page.setDefaultTimeout(10000);
    const quality = gate(), rewrite = gate(), ai = gate(), errors = [];
    let qualityCalls = 0, rewriteCalls = 0;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/v1/text/novel', async route => {
      const payload = route.request().postDataJSON();
      if (payload.action === 'rewrite') {
        rewriteCalls++;
        if (mode === 'rewrite-pending') await rewrite.promise;
      } else if (payload.checks.includes('ai-risk')) {
        if (mode === 'quality-first') await ai.promise;
      } else {
        qualityCalls++;
        if (mode === 'quality-retry' && qualityCalls === 1) {
          await route.fulfill({ status: 503, json: { error: { code: 'MODEL_UPSTREAM', message: '测试水稿失败' } } });
          return;
        }
        if (mode !== 'quality-first') await quality.promise;
      }
      await route.continue();
    });
    const aiPanel = page.locator('[data-result-service-panel="ai-risk"]');
    const qualityPanel = page.locator('[data-result-service-panel="quality"]');
    const generate = page.getByRole('button', { name: '生成改写建议', exact: true });
    const status = page.locator('[data-result-status]');
    const editor = page.getByLabel('编辑正文：第一章', { exact: true });
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}/#/text/novel`);
      await page.getByLabel('作品名称 *').fill('AI独立就绪验证');
      await page.getByLabel('章节名称 *').fill('第一章');
      await page.getByLabel('章节正文', { exact: true }).fill(text);
      await page.getByRole('button', { name: '添加章节', exact: true }).click();
      await page.getByRole('tab', { name: '章节检测', exact: true }).click();
      await page.getByRole('button', { name: '检测已选章节' }).click();
      await page.getByRole('tab', { name: '修改建议', exact: true }).click();
      if (mode === 'quality-first') {
        await qualityPanel.locator('[data-service-progress]').waitFor({ state: 'hidden' });
        await page.waitForFunction(() => document.querySelector('[data-result-service-panel="quality"]').dataset.serviceState === 'completed');
        assert.equal(await generate.isDisabled(), true);
        assert.equal(rewriteCalls, 0);
        ai.release();
      }
      await page.waitForFunction(() => document.querySelector('[data-rewrite-generate]').disabled === false);
      assert.equal(await aiPanel.getAttribute('data-service-state'), 'completed');
      if (mode === 'quality-retry') {
        await status.filter({ hasText: /^部分完成$/ }).waitFor();
        await page.getByRole('tab', { name: '重复与水稿', exact: true }).click();
        await qualityPanel.getByRole('button', { name: '重试本项', exact: true }).click();
        await page.getByRole('tab', { name: 'AI内容分析', exact: true }).click();
        assert.equal(await generate.isEnabled(), true);
      } else if (mode !== 'quality-first') {
        assert.equal(await qualityPanel.getAttribute('data-service-state'), 'running');
        assert.match(await status.innerText(), /处理中/);
      }
      await generate.click();
      if (mode === 'rewrite-pending') {
        await page.waitForFunction(() => document.querySelector('[data-rewrite-status]').textContent.includes('正在生成'));
        quality.release();
        await status.filter({ hasText: /^已完成$/ }).waitFor();
        rewrite.release();
      }
      const proposals = page.locator('.novel-rewrite-proposal');
      await proposals.first().waitFor();
      await proposals.first().getByRole('button', { name: '接受', exact: true }).click();
      const edited = await editor.inputValue();
      assert.match(edited, /她将记录交给同伴/);
      assert.equal(await page.locator('.novel-version-chapter article').count(), 1);
      if (mode === 'quality-pending' || mode === 'quality-retry') {
        // Late quality data must preserve both the accepted text and hidden card state.
        assert.equal(await aiPanel.getByRole('button', { name: '开始检测', exact: true }).isDisabled(), true);
        await clickNovelAction(proposals.first().getByRole('button', { name: '隐藏', exact: true, includeHidden: true }));
        assert.equal(await proposals.count(), 0);
        assert.equal(await editor.inputValue(), edited);
        quality.release();
      }
      await status.filter({ hasText: /^已完成$/ }).waitFor();
      assert.equal(await qualityPanel.getAttribute('data-service-state'), 'completed');
      assert.equal(await editor.inputValue(), edited);
      if (mode === 'quality-pending' || mode === 'quality-retry') {
        assert.equal(await proposals.count(), 0);
        await clickNovelAction(page.locator('[data-rewrite-panel]').getByRole('button', { name: '恢复隐藏建议', exact: true, includeHidden: true }));
      }
      assert.equal(await proposals.first().getByRole('button', { name: '已接受', exact: true }).isDisabled(), true);
      assert.equal(await generate.isDisabled(), true); // Edited text still requires its own fresh AI result.
      assert.equal(await page.locator('.novel-version-chapter article').count(), 1);
      assert.equal(rewriteCalls, 1);
      assert.equal(qualityCalls, mode === 'quality-retry' ? 2 : 1);
      await clickNovelAction(proposals.first().getByRole('button', { name: '恢复', exact: true, includeHidden: true }));
      assert.equal(await editor.inputValue(), text);
      assert.equal(await generate.isEnabled(), true);
      assert.deepEqual(errors, []);
      console.log(`${mode}: AI rewrite ready independently, late quality preserved draft/suggestions and original version.`);
    } finally {
      quality.release(); rewrite.release(); ai.release();
      await page.close();
    }
  }
} finally { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
