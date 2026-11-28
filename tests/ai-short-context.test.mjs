import test from 'node:test';
import assert from 'node:assert/strict';
import {createAiScoringSegments,splitAiSentences} from '../src/modules/text/ai-segmentation.js';
import {sanitizeNewsNovelAiText} from '../src/modules/text/news-novel-ai-input.js';
import {runTextScenario} from '../src/modules/text/service.js';
import {EgteClient} from '../src/modules/text/egte-client.js';
import {scenarios} from '../src/catalog.js';

const news=scenarios.find(item=>item.id==='news'),novel=scenarios.find(item=>item.id==='novel');
const count=value=>(sanitizeNewsNovelAiText(value).text.match(/[\p{L}\p{N}]/gu)||[]).length;
function coverage(content,segments){
  assert.ok(segments.every(item=>content.slice(item.start,item.end)===item.text));
  assert.deepEqual(segments.flatMap(item=>item.sentenceIndexes),splitAiSentences(content).map(item=>item.sentenceIndex));
  assert.ok(segments.every((item,index)=>!index||segments[index-1].end<=item.start));
  if(count(content)>=50)assert.ok(segments.every(item=>count(item.text)>=50));
}

test('不足50字优先合并相邻较短上下文，相同长度选择前文',()=>{
  for(const [left,right,expected] of [[60,80,[[1,2],[3]]],[80,60,[[1],[2,3]]],[60,60,[[1,2],[3]]]]){
    const content='甲'.repeat(left)+'。短句。'+'乙'.repeat(right)+'。',segments=createAiScoringSegments(content);
    assert.deepEqual(segments.map(item=>item.sentenceIndexes),expected);coverage(content,segments);
  }
});

test('合并仍不足50字则重新比较两侧并继续，可超过两句且跨多句段落',()=>{
  const content='甲'.repeat(80)+'。\n短句。\n小句。'+'乙'.repeat(60)+'。',segments=createAiScoringSegments(content);
  assert.deepEqual(segments.map(item=>item.sentenceIndexes),[[1],[2,3,4]]);
  assert.deepEqual(segments[1].paragraphIndexes,[2,3]);assert.equal(segments[1].sentenceCount,3);coverage(content,segments);
});

test('连续短对白、开头与末尾短句均补足，保留空行和emoji位置',()=>{
  for(const content of [Array(11).fill('甲乙丙丁戊。').join(''),'😀'+Array(11).fill('甲乙丙丁戊。').join('\n\n'),'甲'.repeat(99)+'。\n尾。']){
    const segments=createAiScoringSegments(content);coverage(content,segments);
    assert.equal(segments.length,1);assert.ok(segments[0].sentenceCount>=2);
  }
});

test('按清洗后的有效字符数补足，空白和异常字符不充当正文长度',()=>{
  const content='甲'+'\u200B'.repeat(25)+'。\n'+'乙'.repeat(55)+'。',segments=createAiScoringSegments(content);
  assert.equal(segments.length,1);assert.deepEqual(segments[0].sentenceIndexes,[1,2]);assert.equal(segments[0].text,content);coverage(content,segments);
});

test('用户日期与短对白样本只有15字，标点不能凑到50，按较短一侧继续合并',async()=>{
  const example='而现在，是2077年，1月，16日。\n“哈……”';
  assert.equal([...example.replace(/\s/gu,'')].length,23);
  assert.equal([...sanitizeNewsNovelAiText(example).text.replace(/\s/gu,'')].length,27);assert.equal(count(example),15);
  for(const [left,right,expected] of [[70,60,[[1],[2,3,4]]],[60,70,[[1,2,3],[4]]],[60,60,[[1,2,3],[4]]],[40,30,[[1,2,3,4]]]]){
    const content='甲'.repeat(left)+'。\n'+example+'\n'+'乙'.repeat(right)+'。';
    const frontend=createAiScoringSegments(content,{mergeSingleSentenceParagraphs:true});
    assert.deepEqual(frontend.map(item=>item.sentenceIndexes),expected);coverage(content,frontend);
    for(const aiSegments of [frontend,splitAiSentences(content),undefined]){
      const sent=[];
      const egteClient={async analyze({segments}){sent.push(...segments);return segments.map(item=>({segmentId:item.segmentId,status:'success',aiScore:.2,predictedLabel:0}));}};
      const result=await runTextScenario(novel,{action:'analyze',work:{title:'日期短句复现'},chapters:[{localId:'c1',title:'第一章',content,aiSegments}],checks:['ai-risk']},{egteClient});
      assert.equal(sent.length,expected.length);assert.ok(sent.every(item=>count(item.text)>=50));
      assert.deepEqual(result.aiRisk.findings.map(item=>item.sentenceIndexes),expected);
      assert.ok(result.aiRisk.findings.every(item=>item.inputCharacterCount>=50));
    }
  }
});

test('混合短句和标点的连续合并不漏句，正文足够时任何结果都不少于50字',()=>{
  let seed=20261121;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
  const atoms=['甲','乙','abc','2077','，','。','……','“”','😀','\u200B','\uE001','\n','\t','Ⅷ','e\u0301'];
  for(let sample=0;sample<200;sample++){
    const content=Array.from({length:80},()=>atoms[random()%atoms.length]).join('');
    coverage(content,createAiScoringSegments(content,{mergeSingleSentenceParagraphs:Boolean(sample%2)}));
  }
});

test('整篇仍不足50字时合成单个片段，空输入保持为空',()=>{
  const content='甲。\n乙。丙。',segments=createAiScoringSegments(content);
  assert.equal(segments.length,1);assert.equal(segments[0].text,content);assert.equal(count(segments[0].text),3);coverage(content,segments);
  assert.deepEqual(createAiScoringSegments(' \n\t '),[]);
});

test('服务端为旧前端的连续原句和双句分组再次补足并回查完整原文',async()=>{
  const content=Array(11).fill('甲乙丙丁戊。').join('\n'),submitted=[];
  const egteClient={async analyze({segments}){submitted.push(...segments);return segments.map(item=>({segmentId:item.segmentId,status:'success',aiScore:.3,predictedLabel:0}));}};
  const raw=splitAiSentences(content);
  const grouped=[];
  for(let index=0;index<raw.length;index+=2){const items=raw.slice(index,index+2);grouped.push({...items[0],sentenceIndexes:items.map(item=>item.sentenceIndex),end:items.at(-1).end,text:content.slice(items[0].start,items.at(-1).end)});}
  for(const aiSegments of [raw,grouped,undefined]){
    const result=await runTextScenario(news,{action:'analyze',material:{title:'旧版补足',content,aiSegments},checks:['ai-risk']},{egteClient});
    assert.equal(result.aiRisk.findings.length,1);assert.equal(result.aiRisk.findings[0].text,content);assert.equal(result.aiRisk.findings[0].sentenceCount,11);
    assert.deepEqual(result.aiRisk.findings[0].paragraphIndexes,[1,2,3,4,5,6,7,8,9,10,11]);
  }
  assert.equal(submitted.length,3);assert.ok(submitted.every(item=>count(item.text)>=50));
  const forged=[{...grouped[0],sentenceIndexes:[1,3],end:raw[2].end,text:content.slice(0,raw[2].end)}];
  await assert.rejects(()=>runTextScenario(news,{action:'analyze',material:{title:'跳句',content,aiSegments:forged},checks:['ai-risk']},{egteClient}),error=>error.code==='INVALID_AI_SEGMENTS');
});

test('字符已补足后保留算法真实token限制原因，不误报仍不足50字',async()=>{
  const content=Array(11).fill('甲乙丙丁戊。').join('');
  const egteClient={async analyze({segments}){return segments.map(item=>({segmentId:item.segmentId,status:'too-short',reason:'有效token数量不足。'}));}};
  const result=await runTextScenario(news,{action:'analyze',material:{title:'token限制',content},checks:['ai-risk']},{egteClient});
  assert.equal(result.aiRisk.findings[0].reason,'有效token数量不足。');assert.equal(result.aiRisk.findings[0].aiScore,null);
});

test('送检前最终门槛覆盖未清洗文本、内部空格和清洗后缩短的全文',async()=>{
  let calls=0;
  const egteClient={async analyze({segments}){calls++;assert.ok(segments.every(item=>count(item.text)>=50));return segments.map(item=>({segmentId:item.segmentId,status:'success',aiScore:.2,predictedLabel:0}));}};
  for(const content of ['短句。','甲'.repeat(19),'甲'.repeat(49),'甲 '.repeat(48)+'甲','Ａ'.repeat(49),'甲'+'\uE001'.repeat(55),'而现在，是2077年，1月，16日。\n“哈……”']){
    const result=await runTextScenario(news,{action:'analyze',material:{title:'最终门槛',content,aiSegments:splitAiSentences(content)},checks:['ai-risk']},{egteClient});
    assert.ok(result.aiRisk.findings.every(item=>item.inputCharacterCount<50&&item.status==='too-short'&&item.aiScore===null));
  }
  assert.equal(calls,0);
  const result=await runTextScenario(news,{action:'analyze',material:{title:'边界50',content:'甲'.repeat(50)},checks:['ai-risk']},{egteClient});
  assert.equal(calls,1);assert.equal(result.aiRisk.findings[0].inputCharacterCount,50);assert.equal(result.aiRisk.findings[0].status,'success');
});

test('片段补足50字后发生500仍保留真实原因，不继续吞并其他片段',async()=>{
  const example='“你现在逃离东宫，或许还有一线生机。”\n陈峰呵呵一笑：'+'丙'.repeat(30),content='甲'.repeat(60)+'。\n'+example+'\n'+'乙'.repeat(65)+'。';
  assert.equal(count(example),51);
  const egteClient=new EgteClient({env:{EGTE_API_URL:'http://127.0.0.1:8012/api/v1/infer/batch'},fetchImpl:async(_url,options)=>{
    const payload=JSON.parse(options.body);assert.ok(payload.texts.every(text=>count(text)>=50));
    if(payload.texts.some(text=>text.includes('你现在逃离东宫')))return new Response('{}',{status:500});
    return new Response(JSON.stringify({data:{results:payload.texts.map(()=>({ai_score:.2,predicted_label:0}))}}),{status:200});
  }});
  const result=await runTextScenario(novel,{action:'analyze',work:{title:'截图复现'},chapters:[{localId:'1',title:'第一章',content}],checks:['ai-risk']},{egteClient});
  const failed=result.aiRisk.findings.find(item=>item.text.includes('你现在逃离东宫'));assert.ok(failed.inputCharacterCount>=50);
  assert.equal(failed.status,'failed');assert.match(failed.reason,/内部错误/);assert.doesNotMatch(failed.reason,/不足50/);
  assert.equal(result.aiRisk.findings.at(-1).status,'success');
});

test('短章不能借另一章补字，完整长章可评分且不会把短章送给HTTP推理端',async()=>{
  const requests=[];
  const egteClient=new EgteClient({env:{EGTE_API_URL:'http://127.0.0.1:8012/api/v1/infer/batch'},fetchImpl:async(_url,options)=>{
    const payload=JSON.parse(options.body);requests.push(payload);assert.ok(payload.texts.every(text=>count(text)>=50));
    return new Response(JSON.stringify({data:{results:payload.texts.map(()=>({ai_score:.2,predicted_label:0}))}}),{status:200});
  }});
  const short='甲。\n乙。',long='她走进村口的院落，认真核对昨夜留下的记录，再将新的线索写在纸上，准备和同伴商量接下来的行程，随后整理好行囊并且确认所有准备工作已经完成。';
  const result=await runTextScenario(novel,{action:'analyze',work:{title:'边界测试'},chapters:[{localId:'short',title:'短章',content:short},{localId:'long',title:'长章',content:long}],checks:['ai-risk']},{egteClient});
  assert.equal(requests.length,1);assert.equal(result.aiRisk.findings.length,2);
  assert.equal(result.aiRisk.findings[0].chapterId,'short');assert.equal(result.aiRisk.findings[0].text,short);assert.equal(result.aiRisk.findings[0].aiScore,null);
  assert.match(result.aiRisk.findings[0].reason,/不足50/);assert.equal(result.aiRisk.findings[1].status,'success');
});
