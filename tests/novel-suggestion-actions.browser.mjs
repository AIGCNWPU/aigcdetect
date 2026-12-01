import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from '../tmp/browser-check/node_modules/playwright/index.mjs';
import { createServer } from '../scripts/serve.mjs';

const textModelClient = { async analyze({ task, payload }) {
  if (task !== 'novel_rewrite') return { findings: [] };
  return { findings: payload.fragments.map(item => ({ fragmentId: item.fragmentId, after: `${item.before}她将记录交给了同伴。`, reason: '保留原有情节。' })) };
} };
const egteClient = { modelVersion: 'suggestion-actions-fixture', thresholds: { humanMax: .5, aiMin: .8, dominanceMin: .6 }, async analyze({ segments }) {
  return segments.map(item => ({ segmentId: item.segmentId, status: 'success', aiScore: .88, predictedLabel: 1, documentTokens: 60 }));
} };
const server = createServer({ dist: process.argv.includes('--dist'), textModelClient, egteClient });
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1050 } }), errors = [];
page.on('pageerror', error => errors.push(error.message));
const originals = new Map();
const proposals = page.locator('.novel-rewrite-proposal');
const group = title => page.locator('.novel-rewrite-chapter').filter({ has: page.locator('header strong', { hasText: title }) });
const editor = title => page.getByLabel(`编辑正文：${title}`, { exact: true });
const proposal = id => page.locator(`[data-proposal-id="${id}"]`);
async function selection(title, expected) {
  assert.equal(await editor(title).evaluate(node => node.value.slice(node.selectionStart, node.selectionEnd)), expected);
  assert.equal(await editor(title).evaluate(node => document.activeElement === node), true);
}
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/#/text/novel`);
  for (const title of ['甲章', '乙章']) {
    const content = `${title}的她走进院落，逐一核对昨夜留下的记录，向负责值班的同伴确认每个人的去向，随后把新发现的线索按时间顺序整理清楚，准备在天亮之前查明事情的原因。\n${title}的同伴拿来另一份清单，认真询问沿途所见的人和事，确认这些消息并不是重复传闻，才将核对过的线索整理成新的记录，约定在第二天清晨继续调查。`;
    originals.set(title, content);
    await page.getByLabel('作品名称 *').fill('改写建议操作验证');
    await page.getByLabel('章节名称 *').fill(title);
    await page.getByLabel('章节正文', { exact: true }).fill(content);
    await page.getByRole('button', { name: '添加章节', exact: true }).click();
  }
  await page.getByRole('tab', { name: '章节检测', exact: true }).click();
  await page.getByRole('checkbox', { name: /重复与水稿线索/ }).uncheck();
  await page.getByRole('button', { name: '检测已选章节' }).click();
  await page.locator('[data-result-status]').filter({ hasText: /^已完成$/ }).waitFor();
  await page.getByRole('tab', { name: '修改建议', exact: true }).click();
  await page.getByRole('button', { name: '生成改写建议', exact: true }).click();
  await proposals.first().waitFor();
  const count = await proposals.count(); assert.ok(count >= 2);
  assert.equal(await page.getByLabel('筛选修改建议', { exact: true }).inputValue(), 'all');
  assert.equal(await page.getByRole('button', { name: '拒绝', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '恢复隐藏建议', exact: true }).isDisabled(), true);

  const firstId = await group('甲章').locator('[data-proposal-id]').first().getAttribute('data-proposal-id');
  const first = proposal(firstId);
  const before = await first.locator('.novel-rewrite-compare>div').first().locator('p').innerText();
  const after = await first.locator('.novel-rewrite-compare>div').last().locator('p').innerText();
  await first.getByRole('button', { name: '定位', exact: true }).click(); await selection('甲章', before);
  await first.getByRole('button', { name: '接受', exact: true }).click();
  assert.equal(await proposals.count(), count);
  assert.equal(await first.getByRole('button', { name: '已接受', exact: true }).isDisabled(), true);
  await first.getByRole('button', { name: '定位', exact: true }).click(); await selection('甲章', after);
  const accepted = await editor('甲章').inputValue();

  // Ignoring an accepted card only hides it; its text and decision stay applied.
  await first.getByRole('button', { name: '隐藏', exact: true }).click();
  assert.equal(await first.count(), 0);
  assert.equal(await editor('甲章').inputValue(), accepted);
  await group('甲章').getByRole('button', { name: '恢复本章隐藏建议', exact: true }).click();
  assert.equal(await first.getByRole('button', { name: '已接受', exact: true }).isDisabled(), true);
  assert.equal(await editor('甲章').inputValue(), accepted);
  await first.getByRole('button', { name: '恢复', exact: true }).click();
  assert.equal(await editor('甲章').inputValue(), originals.get('甲章'));
  assert.equal(await first.getByRole('button', { name: '接受', exact: true }).isEnabled(), true);

  // Restoring one chapter's ignored suggestions leaves the other chapter hidden.
  const secondId = await group('乙章').locator('[data-proposal-id]').first().getAttribute('data-proposal-id');
  await first.getByRole('button', { name: '隐藏', exact: true }).click();
  await proposal(secondId).getByRole('button', { name: '隐藏', exact: true }).click();
  await group('甲章').getByRole('button', { name: '恢复本章隐藏建议', exact: true }).click();
  assert.equal(await first.count(), 1); assert.equal(await proposal(secondId).count(), 0);
  await page.getByRole('button', { name: '恢复隐藏建议', exact: true }).click();
  assert.equal(await proposals.count(), count);

  // Bulk accept skips ignored suggestions, including when an entire chapter is hidden.
  const chapterCount = await group('乙章').locator('[data-proposal-id]').count();
  for (let index = 0; index < chapterCount; index++) await group('乙章').getByRole('button', { name: '隐藏', exact: true }).first().click();
  assert.equal(await group('乙章').locator('[data-proposal-id]').count(), 0);
  assert.equal(await group('乙章').getByRole('button', { name: '恢复本章隐藏建议', exact: true }).isEnabled(), true);
  await page.getByRole('button', { name: '接受全部选中章节', exact: true }).click();
  await page.getByRole('tab', { name: '全文', exact: true }).click();
  assert.equal(await editor('乙章').inputValue(), originals.get('乙章'));
  await page.getByRole('button', { name: '恢复隐藏建议', exact: true }).click();
  assert.equal(await proposals.count(), count);

  // Acceptance stays visible even when starting from the pending-only filter.
  await page.getByRole('button', { name: '撤回全部已接受建议', exact: true }).click();
  await page.getByLabel('筛选修改建议', { exact: true }).selectOption('pending');
  await first.getByRole('button', { name: '接受', exact: true }).click();
  assert.equal(await page.getByLabel('筛选修改建议', { exact: true }).inputValue(), 'all');
  assert.equal(await first.getByRole('button', { name: '已接受', exact: true }).isDisabled(), true);
  const prefix = '作者补充的前言。';
  await editor('甲章').fill(prefix + await editor('甲章').inputValue());
  assert.equal(await first.getByRole('button', { name: '已接受', exact: true }).isDisabled(), true);
  await first.getByRole('button', { name: '定位', exact: true }).click(); await selection('甲章', after);
  await first.getByRole('button', { name: '隐藏', exact: true }).click();
  await page.getByRole('button', { name: '撤回全部已接受建议', exact: true }).click();
  assert.equal(await editor('甲章').inputValue(), prefix + originals.get('甲章'));
  assert.equal(await first.count(), 0);
  await page.getByRole('button', { name: '恢复隐藏建议', exact: true }).click();
  assert.equal(await first.getByRole('button', { name: '接受', exact: true }).isEnabled(), true);
  await first.getByRole('button', { name: '定位', exact: true }).click(); await selection('甲章', before);

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  assert.deepEqual(errors, []);
  console.log('Novel suggestion actions passed: accepted cards, disabled acceptance, draft location, ignore/restore scopes, hidden bulk actions, manual edits and mobile.');
} finally { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
