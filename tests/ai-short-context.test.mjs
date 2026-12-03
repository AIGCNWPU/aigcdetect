import test from 'node:test';
import assert from 'node:assert/strict';
import {createAiScoringSegments,splitAiSentences} from '../src/modules/text/ai-segmentation.js';
import {sanitizeNewsNovelAiText} from '../src/modules/text/news-novel-ai-input.js';
import {runTextScenario} from '../src/modules/text/service.js';
import {EgteClient} from '../src/modules/text/egte-client.js';
import {scenarios} from '../src/catalog.js';

const news=scenarios.find(item=>item.id==='news'),novel=scenarios.find(item=>item.id==='novel');
const count=value=>[...sanitizeNewsNovelAiText(value).text.replace(/\s/gu,'')].length;
function coverage(content,segments){
  assert.ok(segments.every(item=>content.slice(item.start,item.end)===item.text));
  assert.deepEqual(segments.flatMap(item=>item.sentenceIndexes),splitAiSentences(content).map(item=>item.sentenceIndex));
  assert.ok(segments.every((item,index)=>!index||segments[index-1].end<=item.start));
  if(count(content)>=20)assert.ok(segments.every(item=>count(item.text)>=20));
}

test('不足20字优先合并相邻较短上下文，相同长度选择前文',()=>{
  for(const [left,right,expected] of [[40,60,[[1,2],[3]]],[60,40,[[1],[2,3]]],[40,40,[[1,2],[3]]]]){
    const content='甲'.repeat(left)+'。短句。'+'乙'.repeat(right)+'。',segments=createAiScoringSegments(content);
    assert.deepEqual(segments.map(item=>item.sentenceIndexes),expected);coverage(content,segments);
  }
});

test('合并仍不足20字则重新比较两侧并继续，可超过两句且跨多句段落',()=>{
  const content='甲'.repeat(60)+'。\n短句。\n小句。'+'乙'.repeat(40)+'。',segments=createAiScoringSegments(content);
  assert.deepEqual(segments.map(item=>item.sentenceIndexes),[[1],[2,3,4]]);
  assert.deepEqual(segments[1].paragraphIndexes,[2,3]);assert.equal(segments[1].sentenceCount,3);coverage(content,segments);
});

test('连续短对白、开头与末尾短句均补足，保留空行和emoji位置',()=>{
  for(const content of ['甲。乙。丙。丁。戊。己。庚。辛。壬。癸。子。','😀。\n\n甲。\n乙。\n丙。\n丁。\n戊。\n己。\n庚。\n辛。\n壬。\n癸。','甲'.repeat(99)+'。\n尾。']){
    const segments=createAiScoringSegments(content);coverage(content,segments);
    assert.equal(segments.length,1);assert.ok(segments[0].sentenceCount>=2);
  }
});

test('按清洗后的有效字符数补足，空白和异常字符不充当正文长度',()=>{
  const content='甲'+'\u200B'.repeat(25)+'。\n'+'乙'.repeat(25)+'。',segments=createAiScoringSegments(content);
  assert.equal(segments.length,1);assert.deepEqual(segments[0].sentenceIndexes,[1,2]);assert.equal(segments[0].text,content);coverage(content,segments);
});

test('整篇仍不足20字时合成单个片段，空输入保持为空',()=>{
  const content='甲。\n乙。丙。',segments=createAiScoringSegments(content);
  assert.equal(segments.length,1);assert.equal(segments[0].text,content);assert.equal(count(segments[0].text),6);coverage(content,segments);
  assert.deepEqual(createAiScoringSegments(' \n\t '),[]);
});

test('服务端为旧前端的连续原句和双句分组再次补足并回查完整原文',async()=>{
  const content='甲。\n乙。\n丙。\n丁。\n戊。\n己。\n庚。\n辛。\n壬。\n癸。\n尾。',submitted=[];
  const egteClient={async analyze({segments}){submitted.push(...segments);return segments.map(item=>({segmentId:item.segmentId,status:'success',aiScore:.3,predictedLabel:0}));}};
  const raw=splitAiSentences(content);
  const grouped=[];
  for(let index=0;index<raw.length;index+=2){const items=raw.slice(index,index+2);grouped.push({...items[0],sentenceIndexes:items.map(item=>item.sentenceIndex),end:items.at(-1).end,text:content.slice(items[0].start,items.at(-1).end)});}
  for(const aiSegments of [raw,grouped,undefined]){
    const result=await runTextScenario(news,{action:'analyze',material:{title:'旧版补足',content,aiSegments},checks:['ai-risk']},{egteClient});
    assert.equal(result.aiRisk.findings.length,1);assert.equal(result.aiRisk.findings[0].text,content);assert.equal(result.aiRisk.findings[0].sentenceCount,11);
    assert.deepEqual(result.aiRisk.findings[0].paragraphIndexes,[1,2,3,4,5,6,7,8,9,10,11]);
  }
  assert.ok(submitted.every(item=>count(item.text)>=20));
  const forged=[{...grouped[0],sentenceIndexes:[1,3],end:raw[2].end,text:content.slice(0,raw[2].end)}];
  await assert.rejects(()=>runTextScenario(news,{action:'analyze',material:{title:'跳句',content,aiSegments:forged},checks:['ai-risk']},{egteClient}),error=>error.code==='INVALID_AI_SEGMENTS');
});

test('字符已补足后保留算法真实token限制原因，不误报仍不足20字',async()=>{
  const content='甲。乙。丙。丁。戊。己。庚。辛。壬。癸。子。';
  const egteClient={async analyze({segments}){return segments.map(item=>({segmentId:item.segmentId,status:'too-short',reason:'有效token数量不足。'}));}};
  const result=await runTextScenario(news,{action:'analyze',material:{title:'token限制',content},checks:['ai-risk']},{egteClient});
  assert.equal(result.aiRisk.findings[0].reason,'有效token数量不足。');assert.equal(result.aiRisk.findings[0].aiScore,null);
});

test('送检前最终门槛覆盖未清洗文本、内部空格和清洗后缩短的全文',async()=>{
  let calls=0;
  const egteClient={async analyze({segments}){calls++;assert.ok(segments.every(item=>count(item.text)>=20));return segments.map(item=>({segmentId:item.segmentId,status:'success',aiScore:.2,predictedLabel:0}));}};
  for(const content of ['短句。','甲'.repeat(19),'甲 '.repeat(18)+'甲','Ａ'.repeat(19),'甲'+'\uE001'.repeat(25)]){
    const result=await runTextScenario(news,{action:'analyze',material:{title:'最终门槛',content,aiSegments:splitAiSentences(content)},checks:['ai-risk']},{egteClient});
    assert.ok(result.aiRisk.findings.every(item=>item.inputCharacterCount<20&&item.status==='too-short'&&item.aiScore===null));
  }
  assert.equal(calls,0);
  const result=await runTextScenario(news,{action:'analyze',material:{title:'边界20',content:'甲'.repeat(20)},checks:['ai-risk']},{egteClient});
  assert.equal(calls,1);assert.equal(result.aiRisk.findings[0].inputCharacterCount,20);assert.equal(result.aiRisk.findings[0].status,'success');
});

test('截图中的26字片段属于算法500，回执记录真实送检字数且不把内部异常当作短文本继续合并',async()=>{
  const example='“你现在逃离东宫，或许还有一线生机。”\n陈峰呵呵一笑：',content='甲'.repeat(40)+'。\n'+example+'\n'+'乙'.repeat(45)+'。';
  assert.equal(count(example),26);
  const egteClient=new EgteClient({env:{EGTE_API_URL:'http://127.0.0.1:8012/api/v1/infer/batch'},fetchImpl:async(_url,options)=>{
    const payload=JSON.parse(options.body);assert.ok(payload.texts.every(text=>count(text)>=20));
    if(payload.texts.some(text=>text.includes('你现在逃离东宫')))return new Response('{}',{status:500});
    return new Response(JSON.stringify({data:{results:payload.texts.map(()=>({ai_score:.2,predicted_label:0}))}}),{status:200});
  }});
  const result=await runTextScenario(novel,{action:'analyze',work:{title:'截图复现'},chapters:[{localId:'1',title:'第一章',content}],checks:['ai-risk']},{egteClient});
  assert.equal(result.aiRisk.findings.length,3);
  const failed=result.aiRisk.findings[1];assert.equal(failed.text,example);assert.equal(failed.inputCharacterCount,26);
  assert.equal(failed.status,'failed');assert.match(failed.reason,/内部错误/);assert.doesNotMatch(failed.reason,/少于20/);
  assert.equal(result.aiRisk.findings[0].status,'success');assert.equal(result.aiRisk.findings[2].status,'success');
});

test('短章不能借另一章补字，完整长章可评分且不会把短章送给HTTP推理端',async()=>{
  const requests=[];
  const egteClient=new EgteClient({env:{EGTE_API_URL:'http://127.0.0.1:8012/api/v1/infer/batch'},fetchImpl:async(_url,options)=>{
    const payload=JSON.parse(options.body);requests.push(payload);assert.ok(payload.texts.every(text=>count(text)>=20));
    return new Response(JSON.stringify({data:{results:payload.texts.map(()=>({ai_score:.2,predicted_label:0}))}}),{status:200});
  }});
  const short='甲。\n乙。',long='她走进村口的院落，认真核对昨夜留下的记录，再将新的线索写在纸上，准备和同伴商量接下来的行程。';
  const result=await runTextScenario(novel,{action:'analyze',work:{title:'边界测试'},chapters:[{localId:'short',title:'短章',content:short},{localId:'long',title:'长章',content:long}],checks:['ai-risk']},{egteClient});
  assert.equal(requests.length,1);assert.equal(result.aiRisk.findings.length,2);
  assert.equal(result.aiRisk.findings[0].chapterId,'short');assert.equal(result.aiRisk.findings[0].text,short);assert.equal(result.aiRisk.findings[0].aiScore,null);
  assert.match(result.aiRisk.findings[0].reason,/少于20/);assert.equal(result.aiRisk.findings[1].status,'success');
});
