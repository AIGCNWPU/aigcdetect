import assert from 'node:assert/strict';
import {once} from 'node:events';
import {chromium} from '../tmp/browser-check/node_modules/playwright/index.mjs';
import {createServer} from '../scripts/serve.mjs';

const egteClient={async analyze({segments}){
  assert.ok(segments.every(item=>[...item.text.replace(/\s/gu,'')].length>=20));
  return segments.map(item=>({segmentId:item.segmentId,status:'success',aiScore:.88,predictedLabel:1,documentTokens:40}));
}};
const textModelClient={async analyze({task,payload}){
  assert.equal(task,'novel_rewrite');
  return{findings:payload.fragments.map(item=>({fragmentId:item.fragmentId,after:item.before+'她核对记录后继续前行。',reason:'保留情节。'}))};
}};
const server=createServer({dist:process.argv.includes('--dist'),egteClient,textModelClient});server.listen(0,'127.0.0.1');await once(server,'listening');
const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'msedge',headless:true}),page=await browser.newPage({viewport:{width:1500,height:1000}}),errors=[];
page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(10000);
const base=`http://127.0.0.1:${server.address().port}`,content='甲。\n乙。\n丙。\n丁。\n戊。\n己。\n庚。\n辛。\n壬。\n癸。\n尾。';
const done=()=>page.locator('[data-result-status]').filter({hasText:'已完成'}).waitFor();
try{
  await page.goto(`${base}/#/text/news`);await page.getByLabel('稿件标题 *').fill('短段新闻');await page.getByLabel('稿件正文 *').fill(content);
  await page.getByRole('checkbox',{name:/三审三校/}).uncheck();
  const newsRequest=page.waitForRequest(request=>request.url().endsWith('/text/news')&&request.method()==='POST');
  await page.getByRole('button',{name:'保存并开始检测',exact:true}).click();
  const newsPayload=(await newsRequest).postDataJSON();assert.equal(newsPayload.material.aiSegments.length,1);assert.equal(newsPayload.material.aiSegments[0].sentenceCount,11);await done();
  let ai=page.locator('[data-result-service-panel="ai-risk"]');assert.equal(await ai.locator('.text-review-original').textContent(),content);
  await ai.getByRole('button',{name:'定位原文',exact:true}).click();assert.ok(await ai.locator('.text-review-mark.is-active').count());

  await page.goto(`${base}/#/text/novel`);
  for(const title of ['甲章','乙章']){
    await page.getByLabel('作品名称 *').fill('短句连续合并');await page.getByLabel('章节名称 *').fill(title);await page.getByLabel('章节正文',{exact:true}).fill(content);await page.getByRole('button',{name:'添加章节',exact:true}).click();
  }
  await page.getByRole('tab',{name:'章节检测',exact:true}).click();await page.getByRole('checkbox',{name:/重复与水稿线索/}).uncheck();
  const novelRequest=page.waitForRequest(request=>request.url().endsWith('/text/novel')&&request.method()==='POST');
  await page.getByRole('button',{name:'检测已选章节',exact:true}).click();const novelPayload=(await novelRequest).postDataJSON();
  assert.equal(novelPayload.chapters.length,2);assert.ok(novelPayload.chapters.every(chapter=>chapter.aiSegments.length===1&&chapter.aiSegments[0].sentenceCount===11));await done();
  ai=page.locator('[data-result-service-panel="ai-risk"]');await page.getByRole('tab',{name:'甲章',exact:true}).click();assert.equal(await ai.locator('.text-review-original').textContent(),content);
  await page.getByRole('tab',{name:'修改建议',exact:true}).click();await page.getByRole('button',{name:'生成改写建议',exact:true}).click();await page.locator('.novel-rewrite-proposal').first().waitFor();
  await page.locator('.novel-rewrite-proposal').first().getByRole('button',{name:'接受',exact:true}).click();
  assert.equal(await ai.getByLabel('编辑正文：甲章',{exact:true}).inputValue(),content+'她核对记录后继续前行。');
  const recheck=page.waitForRequest(request=>request.url().endsWith('/text/novel')&&request.method()==='POST'&&request.postDataJSON().action==='analyze');
  await ai.getByRole('button',{name:'开始检测',exact:true}).click();const recheckPayload=(await recheck).postDataJSON();
  assert.equal(recheckPayload.chapters.length,2);assert.equal(recheckPayload.chapters[0].content,content+'她核对记录后继续前行。');assert.equal(recheckPayload.chapters[1].content,content);await done();
  assert.deepEqual(errors,[]);console.log('Short context browser passed: news/novel payloads, 11-sentence fragments, original highlights, rewrite acceptance and joint recheck');
}finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
