import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from '../tmp/browser-check/node_modules/playwright/index.mjs';
import { createServer } from '../scripts/serve.mjs';

const text = '她走进院落，逐一核对昨夜留下的记录，向负责值班的同伴确认每个人的去向，随后把新发现的线索按时间顺序整理清楚，准备在天亮之前找到事情的真正原因。';
const egteClient = { modelVersion: 'history-fixture', thresholds: { humanMax: .5, aiMin: .8, dominanceMin: .6 }, async analyze({ segments }) {
  return segments.map(item => ({ segmentId: item.segmentId, status: 'success', aiScore: .88, predictedLabel: 1, documentTokens: 50 }));
} };
const server = createServer({ dist: process.argv.includes('--dist'), egteClient });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }), errors = [];
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(10000);
const history = page.locator('.novel-version-chapter');
async function upload(title, content = text) {
  await page.getByRole('tab', { name: '作品与章节', exact: true }).click();
  await page.locator('[name=document]').setInputFiles({ name: `${title}.txt`, mimeType: 'text/plain', buffer: Buffer.from(content) });
  await page.locator('[data-document-status]').filter({ hasText: '正文已读取' }).waitFor();
  await page.getByRole('button', { name: '添加章节', exact: true }).click();
}
async function detect() {
  await page.getByRole('tab', { name: '章节检测', exact: true }).click();
  await page.getByRole('checkbox', { name: /重复与水稿线索/ }).uncheck();
  await page.getByRole('button', { name: '检测已选章节' }).click();
  await page.locator('[data-result-status]').filter({ hasText: /^已完成$/ }).waitFor();
}
async function remove(title) {
  await page.getByRole('tab', { name: '作品与章节', exact: true }).click();
  await page.locator('.novel-chapter-list li').filter({ has: page.locator('strong', { hasText: title }) }).getByRole('button', { name: '删除', exact: true }).click();
}
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/#/text/novel`);
  await page.getByLabel('作品名称 *', { exact: true }).fill('章节历史隔离');
  await upload('第一章');
  await upload('第二章');
  await detect();
  assert.equal(await history.count(), 2);

  // A normal edit to a chapter still retains its earlier versions.
  await page.getByRole('tab', { name: '作品与章节', exact: true }).click();
  await page.locator('.novel-chapter-list li').first().getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByLabel('章节正文', { exact: true }).fill(text + '她将核对好的记录交给同伴。');
  await page.getByRole('button', { name: '保存章节', exact: true }).click();
  await detect();
  assert.equal(await history.first().locator('article').count(), 2);
  assert.equal(await history.nth(1).locator('article').count(), 1);

  // Removing a chapter immediately removes its history, preserving the other one.
  await remove('第一章');
  assert.equal(await history.count(), 1);
  assert.match(await history.innerText(), /第二章/);
  await remove('第二章');
  assert.equal(await history.count(), 0);

  // Reusing a filename/title does not resurrect the removed chapter's versions.
  await upload('第一章', text + '这是重新上传的新章节材料。');
  assert.equal(await history.count(), 0);
  await detect();
  assert.equal(await history.count(), 1);
  assert.equal(await history.locator('article').count(), 1);
  assert.match(await history.innerText(), /v1 · 原版/);

  // Renaming the work does not delete the retained chapter's versions.
  await page.getByRole('tab', { name: '作品与章节', exact: true }).click();
  await page.getByLabel('作品名称 *', { exact: true }).fill('另一部作品');
  assert.equal(await history.count(), 1);
  await page.getByLabel('作品名称 *', { exact: true }).fill('章节历史隔离');
  assert.equal(await history.count(), 1);

  // An old response finishing its asynchronous hash after deletion stays discarded.
  await remove('第一章');
  await upload('即将删除的章节');
  await page.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let paused = false;
    crypto.subtle.digest = async (...args) => {
      if (!paused) {
        paused = true;
        window.historyHashStarted = true;
        await new Promise(resolve => { window.releaseHistoryHash = resolve; });
      }
      const value = await digest(...args);
      window.historyHashFinished = true;
      return value;
    };
  });
  await page.getByRole('tab', { name: '章节检测', exact: true }).click();
  await page.getByRole('button', { name: '检测已选章节' }).click();
  await page.waitForFunction(() => window.historyHashStarted);
  await remove('即将删除的章节');
  await upload('新上传章节');
  await page.evaluate(() => window.releaseHistoryHash());
  await page.waitForFunction(() => window.historyHashFinished);
  assert.equal(await history.count(), 0);
  await detect();
  assert.equal(await history.count(), 1);
  assert.match(await history.innerText(), /新上传章节/);
  assert.doesNotMatch(await history.innerText(), /即将删除/);
  assert.equal(await history.locator('article').count(), 1);
  assert.deepEqual(errors, []);
  console.log('Novel history browser passed: removed chapters, retained versions, repeated names, renaming and late detection results.');
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
