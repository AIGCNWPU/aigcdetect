import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { chromium } from '../tmp/browser-check/node_modules/playwright/index.mjs';
import { createServer } from '../scripts/serve.mjs';
import { clickNovelAction } from './helpers/novel-actions.mjs';

const textModelClient = { async analyze({ task, payload }) {
  return { findings: task === 'novel_rewrite' ? payload.fragments.map(item => ({ fragmentId: item.fragmentId, after: `${item.before}她把记录交给同伴。`, reason: '保留人物的行动与线索。' })) : [] };
} };
const egteClient = { modelVersion: 'popover-fixture', thresholds: { humanMax: .5, aiMin: .8, dominanceMin: .6 }, async analyze({ segments }) {
  return segments.map(item => ({ segmentId: item.segmentId, status: 'success', aiScore: .88, predictedLabel: 1, documentTokens: 60 }));
} };
const server = createServer({ dist: process.argv.includes('--dist'), textModelClient, egteClient });
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }), errors = [];
page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(error.message));
const screenshots = 'output/novel-floating-menus-20261205';
await mkdir(screenshots, { recursive: true });
const suffix = process.argv.includes('--dist') ? '-dist' : '';
const ai = page.locator('[data-result-service-panel="ai-risk"]');
const panel = page.locator('[data-rewrite-panel]');
const menuFor = action => action.locator('xpath=ancestor::details');
const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const rects = () => ai.evaluate(node => [...node.querySelectorAll('.text-review-source,.text-review-source-body,.novel-rewrite-chapter,.novel-rewrite-proposal')].map(element => {
  const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height };
}));
async function checkMenu(action, name) {
  const menu = menuFor(action), summary = menu.locator(':scope > summary'), items = menu.locator(':scope > .novel-action-menu-items');
  await summary.scrollIntoViewIfNeeded(); await frames();
  const before = await rects();
  await summary.click(); await frames();
  assert.equal(await items.evaluate(node => node.matches(':popover-open')), true, `${name} opens in the top layer`);
  const after = await rects(); assert.equal(before.length, after.length);
  for (let i = 0; i < before.length; i++) for (const key of ['x', 'y', 'width', 'height']) {
    assert.ok(Math.abs(before[i][key] - after[i][key]) < .5, `${name} moves ${i}.${key}: ${before[i][key]} → ${after[i][key]}`);
  }
  assert.equal(await items.evaluate(node => {
    const box = node.getBoundingClientRect();
    return box.left >= 7 && box.right <= innerWidth - 7 && box.top >= 7 && box.bottom <= innerHeight - 7;
  }), true, `${name} fits the viewport`);
  assert.equal(await action.evaluate(node => {
    const box = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }), true, `${name} action is not clipped or covered`);
  await page.screenshot({ path: `${screenshots}/${name}${suffix}.png` });
  await summary.press('Escape');
  assert.equal(await items.isVisible(), false);
  assert.equal(await summary.evaluate(node => document.activeElement === node), true);
}
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/#/text/novel`);
  for (const title of ['甲章', '乙章']) {
    await page.getByLabel('作品名称 *').fill('悬浮菜单验证');
    await page.getByLabel('章节名称 *').fill(title);
    await page.getByLabel('章节正文', { exact: true }).fill(`${title}的她走进院落，逐一核对昨夜留下的记录，向负责值班的同伴确认每个人的去向，随后把新发现的线索按时间顺序整理清楚，准备在天亮之前查明事情的原因。`);
    await page.getByRole('button', { name: '添加章节', exact: true }).click();
  }
  await page.getByRole('tab', { name: '章节检测', exact: true }).click();
  await page.getByRole('checkbox', { name: /重复与水稿线索/ }).uncheck();
  await page.getByRole('button', { name: '检测已选章节' }).click();
  await page.locator('[data-result-status]').filter({ hasText: /^已完成$/ }).waitFor();
  await page.getByRole('tab', { name: '修改建议', exact: true }).click();
  await page.getByRole('button', { name: '生成改写建议', exact: true }).click();
  await panel.locator('.novel-rewrite-proposal').first().waitFor();
  const actions = [
    ['body', ai.getByRole('button', { name: '撤销上一步', exact: true, includeHidden: true })],
    ['batch', panel.locator('[data-rewrite-accept-all]')],
    ['chapter', panel.locator('[data-accept-chapter]').first()],
    ['card', panel.locator('[data-rewrite-ignore]').first()],
  ];
  for (const [name, action] of actions) await checkMenu(action, name);

  const bulkMenu = menuFor(actions[1][1]), bulkSummary = bulkMenu.locator(':scope > summary'), bulkItems = bulkMenu.locator('.novel-action-menu-items');
  await bulkSummary.press('ArrowDown');
  assert.equal(await actions[1][1].evaluate(node => document.activeElement === node), true);
  await page.keyboard.press('ArrowDown');
  assert.equal(await panel.locator('[data-rewrite-restore-all]').evaluate(node => document.activeElement === node), true);
  await page.keyboard.press('Home');
  assert.equal(await actions[1][1].evaluate(node => document.activeElement === node), true);
  await page.keyboard.press('Escape');
  await bulkSummary.click();
  await page.locator('.topbar').click({ position: { x: 700, y: 30 } });
  assert.equal(await bulkItems.isVisible(), false, 'click outside the novel container dismisses the popup');
  await bulkSummary.click();
  await page.getByLabel('筛选修改建议', { exact: true }).focus();
  assert.equal(await bulkItems.isVisible(), false, 'keyboard focus leaving the menu dismisses it');

  // Keep an anchor at the bottom of its independently scrolling panel. The
  // dropdown must remain hit-testable outside that panel's overflow boundary.
  await page.setViewportSize({ width: 1440, height: 1200 });
  const lastChapterAction = panel.locator('[data-accept-chapter]').last();
  const lastMenu = menuFor(lastChapterAction), lastSummary = lastMenu.locator(':scope > summary');
  await lastSummary.scrollIntoViewIfNeeded();
  await ai.locator('.text-review-workspace').evaluate(node => {
    node.scrollIntoView({ block: 'start' }); document.querySelector('.main-content').scrollTop -= 100;
  });
  await lastSummary.evaluate(node => {
    const scroller = node.closest('.text-review-problems');
    scroller.scrollTop += node.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom + 12;
  });
  await frames(); await lastSummary.click(); await frames();
  const overflow = await lastMenu.locator('.novel-action-menu-items').evaluate(node => ({
    popup: node.getBoundingClientRect().toJSON(), panel: node.closest('.text-review-problems').getBoundingClientRect().toJSON(), anchor: node.parentElement.querySelector('summary').getBoundingClientRect().toJSON(),
  }));
  assert.ok(overflow.popup.bottom > overflow.panel.bottom, JSON.stringify(overflow));
  assert.equal(await lastChapterAction.evaluate(node => {
    const box = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(box.left + 10, box.bottom - 10));
  }), true);
  await page.screenshot({ path: `${screenshots}/overflow-boundary${suffix}.png` });
  await lastSummary.press('Escape');

  await bulkSummary.scrollIntoViewIfNeeded(); await bulkSummary.click();
  await page.locator('.main-content').evaluate(node => { node.scrollTop += 16; }); await frames();
  assert.equal(await bulkItems.evaluate(node => node.matches(':popover-open')), true, 'a visible anchor follows outer scrolling');
  assert.equal(await bulkItems.evaluate(node => {
    const anchor = node.parentElement.querySelector('summary').getBoundingClientRect(), box = node.getBoundingClientRect();
    return Math.abs(box.top - anchor.bottom - 6) < 1 || Math.abs(anchor.top - box.bottom - 6) < 1;
  }), true);
  await ai.locator('.text-review-problems').evaluate(node => { node.scrollTop = node.scrollHeight; }); await frames();
  assert.equal(await bulkItems.isVisible(), false, 'an anchor scrolled out of its panel dismisses the popup');

  await page.setViewportSize({ width: 390, height: 844 });
  for (const [name, action] of actions) await checkMenu(action, `${name}-mobile`);
  await bulkSummary.scrollIntoViewIfNeeded(); await bulkSummary.click();
  await page.setViewportSize({ width: 390, height: 820 });
  await bulkItems.waitFor({ state: 'hidden' });
  assert.equal(await bulkItems.isVisible(), false, 'resize dismisses the popup');

  await clickNovelAction(panel.locator('[data-rewrite-ignore]').first());
  await page.setViewportSize({ width: 1440, height: 240 });
  await bulkSummary.scrollIntoViewIfNeeded();
  await bulkSummary.evaluate(node => { document.querySelector('.main-content').scrollTop += node.getBoundingClientRect().top - innerHeight / 2; });
  await frames(); await bulkSummary.click();
  assert.equal(await bulkItems.evaluate(node => {
    const box = node.getBoundingClientRect(), anchor = node.parentElement.querySelector('summary').getBoundingClientRect();
    return box.bottom <= anchor.top && box.top >= 7 && node.scrollHeight > node.clientHeight;
  }), true, 'short viewport flips upward and constrains menu height');
  await bulkItems.evaluate(node => { node.scrollTop = node.scrollHeight; }); await frames();
  assert.equal(await bulkItems.evaluate(node => node.matches(':popover-open')), true, 'scrolling inside the popup does not dismiss it');
  await bulkItems.evaluate(node => { node.scrollTop = 0; });
  await bulkSummary.press('End');
  assert.equal(await panel.locator('[data-rewrite-restore-ignored]').evaluate(node => {
    const box = node.getBoundingClientRect(), popup = node.parentElement.getBoundingClientRect();
    return document.activeElement === node && box.top >= popup.top && box.bottom <= popup.bottom;
  }), true, 'End focuses the last enabled action and scrolls it into the short popup');
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 1440, height: 1000 });
  await bulkSummary.scrollIntoViewIfNeeded(); await bulkSummary.click();
  await page.evaluate(() => { location.hash = '/text/news'; });
  await page.getByLabel('稿件标题 *').waitFor();
  assert.equal(await page.locator(':popover-open').count(), 0, 'leaving the page removes its popup');
  assert.deepEqual(errors, []);
  console.log('Novel floating menus passed: four scopes keep source/cards fixed, top-layer overflow hit tests, keyboard/focus, outside dismissal, scroll tracking, viewport flipping, mobile and route cleanup.');
} finally { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
