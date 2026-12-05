import assert from 'node:assert/strict';
import {once} from 'node:events';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {createProviderHttpServer} from '../src/http.mjs';
import {createRuntime,contentHash} from '../src/runtime.mjs';
import {toolDefinitions,callTool} from '../src/tools.mjs';
import {createProxiedPageRequest} from '../src/public-request.mjs';
import {aiInputCharacterCount} from '../src/core/ai-segmentation.js';

const root=fileURLToPath(new URL('../',import.meta.url)),secret='fixture-private-key';
const reported='而现在，是2077年，1月，16日。\n“哈……”';
const content='他走入熟悉的院落，仔细核对手上的记录，并将事情的经过完整告诉同行的人。\n'+reported+'\n她收好桌上的书信，转身向门口走去，准备向来人询问昨天发生的事情。';
const headers={'content-type':'application/json'};

async function upstream(){
  const calls=[];
  const server=http.createServer(async(request,response)=>{
    try{
      const chunks=[];for await(const chunk of request)chunks.push(chunk);
      const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):null;
      calls.push({url:request.url,method:request.method,body});
      response.setHeader('content-type','application/json');
      if(request.url==='/health')return response.end(JSON.stringify({status:'ok',ready:true}));
      if(request.url==='/v1/models'){
        assert.equal(request.headers.authorization,`Bearer ${secret}`);return response.end(JSON.stringify({data:[{id:'fixture'}]}));
      }
      if(request.url==='/api/v1/infer/batch'){
        assert.ok(body.texts.every(text=>aiInputCharacterCount(text)>=50));
        assert.ok(body.texts.every(text=>text!==reported));
        return response.end(JSON.stringify({data:{results:body.texts.map(()=>({ai_score:.91,predicted_label:1,document_tokens:40}))}}));
      }
      if(request.url==='/v1/chat/completions'){
        assert.equal(request.headers.authorization,`Bearer ${secret}`);
        assert.equal(body.reasoning_effort,'high');
        const payload=JSON.parse(body.messages.at(-1).content);
        let findings=[];
        if(payload.fragments)findings=payload.fragments.map(fragment=>({fragmentId:fragment.fragmentId,after:fragment.before+'他核对完记录后继续前行。',reason:'保留叙事。'}));
        else if(payload.reviewStage){
          const paragraph=payload.paragraphs[0];
          findings=[{paragraphId:paragraph.paragraphId,quote:paragraph.text,type:'表达核查',severity:'warning',message:'请核实记录。',suggestion:'与原始记录核对。'}];
        }else if(payload.paragraphs){
          const paragraph=payload.paragraphs[0];
          findings=[{type:'padding',severity:'warning',message:'这段可以精简。',suggestion:'保留必要情节。',evidence:[{paragraphId:paragraph.paragraphId,quote:paragraph.text}]}];
        }
        return response.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({findings})}}]}));
      }
      response.writeHead(404);response.end('{}');
    }catch(error){response.writeHead(500);response.end(JSON.stringify({error:error.message}));}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}`;
  return{server,calls,env:{
    MCP_ENV_FILE:path.join(root,'test','not-a-config.env'),MCP_PROFILE:'local',
    EGTE_API_URL:base+'/api/v1/infer/batch',TEXT_MODEL_PROVIDER:'deepseek',
    TEXT_MODEL_API_URL:base+'/v1/chat/completions',TEXT_MODEL_API_KEY:secret,TEXT_MODEL_NAME:'fixture',
    TEXT_MODEL_ALLOW_INSECURE_LOCAL:'true',TEXT_MODEL_REASONING_EFFORT:'high',
    TEXT_IMPORT_PARSER_ENABLED:'0',TEXT_IMPORT_BROWSER_ENABLED:'0',
    HTTPS_PROXY:'',HTTP_PROXY:'',NO_PROXY:'',
  }};
}

async function closeServer(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}

async function exercise(client,{imports=false}={}){
  const list=await client.listTools();assert.deepEqual(list.tools.map(item=>item.name),toolDefinitions.map(item=>item.name));
  assert.equal(list.tools.find(item=>item.name==='news_detect_ai').inputSchema.properties.content.maxLength,50000);
  const rewriteSchema=list.tools.find(item=>item.name==='novel_suggest_rewrites').inputSchema;
  assert.ok(rewriteSchema.properties.chapters.items.required.includes('contentHash'));
  const call=async(name,args)=>{const result=await client.callTool({name,arguments:args});assert.equal(result.isError,undefined,JSON.stringify(result));assert.equal(JSON.stringify(result).includes(secret),false);return result.structuredContent;};
  const status=await call('text_service_status',{});assert.equal(status.egte.reachable,true);assert.equal(status.model.reachable,true);
  assert.doesNotMatch(JSON.stringify(status),/https?:|127\.0\.0\.1|apiKey/);
  const ai=await call('news_detect_ai',{title:'协议新闻',content,detail:'full'});
  assert.ok(ai.aiRisk.findings.every(item=>item.inputCharacterCount>=50));
  assert.ok(ai.aiRisk.findings.some(item=>item.text.includes(reported)&&item.text!==reported));
  assert.ok(ai.aiRisk.fragments[0].modelVersion);assert.equal(ai.aiRisk.fragments[0].thresholds.aiMin,.8);
  const proof=await call('news_proofread',{title:'协议新闻',content});assert.equal(proof.proofreading.stages.length,6);
  for(const stage of proof.proofreading.stages){assert.ok(stage.objective);assert.ok(stage.checks.length);assert.ok(stage.issues.length);}
  const chapters=[{id:'c1',title:'第一章',content},{id:'c2',title:'第二章',content}];
  const novel=await call('novel_detect_ai',{workTitle:'协议作品',chapters,detail:'full'});
  assert.equal(novel.aiRisk.chapters.length,2);assert.equal(novel.aiRisk.chapters[0].contentHash,contentHash(content));
  for(const chapter of novel.aiRisk.chapters)assert.ok(chapter.findings.every(item=>item.inputCharacterCount>=50));
  const quality=await call('novel_detect_quality',{workTitle:'协议作品',chapters:[chapters[0]]});assert.equal(quality.coverage.crossChapter,'not-available');
  const qualityChapter=quality.quality.chapterResults[0];
  assert.equal(qualityChapter.contentHash,contentHash(content));assert.ok(qualityChapter.fragments.length);
  const qualityRewritten=await call('novel_suggest_quality_rewrites',{workTitle:'协议作品',chapters:[{...chapters[0],contentHash:qualityChapter.contentHash,fragments:qualityChapter.fragments}]});
  assert.ok(qualityRewritten.proposals.length);assert.equal(qualityRewritten.proposals[0].label,'padding');
  const multi=await call('novel_detect_quality',{workTitle:'协议作品',chapters});assert.equal(multi.coverage.crossChapter,'same-request');
  const chapter=novel.aiRisk.chapters[0];
  const rewriteInput={...chapters[0],contentHash:chapter.contentHash,fragments:chapter.fragments};
  const rewritten=await call('novel_suggest_rewrites',{workTitle:'协议作品',chapters:[rewriteInput]});assert.ok(rewritten.proposals.length);
  assert.equal(chapters[0].content,content);
  const stale=await client.callTool({name:'novel_suggest_rewrites',arguments:{workTitle:'协议作品',chapters:[{...rewriteInput,content:content+'正文发生修改。'}]}});
  assert.equal(stale.isError,true);assert.equal(stale.structuredContent.error.code,'STALE_REWRITE_SOURCE');
  for(const [name,url] of [['news_import_article','https://news.example/article'],['novel_import_chapter','https://wap.faloo.com/1_1.html']]){
    if(imports){const result=await call(name,{url});assert.ok(result.content.length>50);assert.ok(result.title);}
    else{
      const denied=await client.callTool({name,arguments:{url:'http://127.0.0.1/private'}});assert.equal(denied.isError,true);assert.equal(denied.structuredContent.error.code,'PRIVATE_ADDRESS');
    }
  }
  const tooLarge=await client.callTool({name:'news_detect_ai',arguments:{title:'超限',content:'甲'.repeat(50001)}});
  assert.equal(tooLarge.isError,true);
}

test('真实stdio入口通过SDK握手和工具调用，保持最新合并、六阶段审校及哈希约束', {timeout:30000},async()=>{
  const fixture=await upstream(),client=new Client({name:'stdio-fixture',version:'1.0.0'});
  const transport=new StdioClientTransport({command:process.execPath,args:[path.join(root,'src/stdio.mjs')],cwd:root,env:fixture.env,stderr:'pipe'});
  let stderr='';transport.stderr?.on('data',chunk=>{stderr+=chunk;});
  try{await client.connect(transport);await exercise(client);assert.equal(stderr.includes(secret),false);}
  finally{await client.close();await closeServer(fixture.server);}
});

test('HTTP服务经真实SDK调用九个工具，公开导入走独立核心而非原网页网关', {timeout:30000},async()=>{
  const fixture=await upstream();let imports=0;
  const runtime=createRuntime({env:{...fixture.env,MCP_PROFILE:'provider'},pageRequest:null,importOptions:{
    lookup:async()=>[{address:'93.184.216.34',family:4}],
    request:async target=>{
      imports++;
      const html=target.url.hostname==='news.example'
        ? `<script type="application/ld+json">${JSON.stringify({'@type':'NewsArticle',headline:'公开新闻',articleBody:content.repeat(2)})}</script>`
        : `<html><title>示例作品_第一章_免费小说阅读_飞卢小说网</title><h1>第一章</h1><div class="nodeContent"><p>${content.repeat(2)}</p></div></html>`;
      return{status:200,headers:{'content-type':'text/html'},body:Buffer.from(html)};
    },
  }});
  const server=createProviderHttpServer({env:{MCP_AUTH_TOKEN:'test-token'},runtime});server.listen(0,'127.0.0.1');await once(server,'listening');
  const url=new URL(`http://127.0.0.1:${server.address().port}/mcp`),client=new Client({name:'http-fixture',version:'1.0.0'});
  const transport=new StreamableHTTPClientTransport(url,{requestInit:{headers:{Authorization:'Bearer test-token'}}});
  try{
    assert.equal((await fetch(url)).status,401);
    assert.equal((await fetch(new URL('/other',url),{headers:{Authorization:'Bearer test-token'}})).status,404);
    await client.connect(transport);await exercise(client,{imports:true});assert.equal(imports,2);
    assert.ok(fixture.calls.every(call=>!call.url.startsWith('/api/v1/text/')));
  }finally{await client.close();await closeServer(server);await closeServer(fixture.server);}
});

test('状态探测拒绝404、未授权及未就绪，输出不带配置地址或密钥',{timeout:5000},async()=>{
  const cases=[{status:404,body:'{}'},{status:401,body:'{}'},{status:200,body:JSON.stringify({status:'degraded',ready:false})}];
  for(const response of cases){
    const runtime=createRuntime({env:{EGTE_API_URL:'http://127.0.0.1:8012/api/v1/infer/batch',TEXT_MODEL_API_KEY:secret,TEXT_MODEL_PROVIDER:'deepseek',TEXT_IMPORT_PARSER_ENABLED:'0'},fetchImpl:async()=>new Response(response.body,{status:response.status})});
    const result=await callTool(runtime,'text_service_status',{});
    assert.equal(result.structuredContent.egte.reachable,false);assert.equal(JSON.stringify(result).includes(secret),false);
    if(response.status!==200)assert.equal(result.structuredContent.model.reachable,false);
  }
});

test('改写必须带上次检测哈希，省略时不调用模型；未知异常不泄露内部配置',async()=>{
  let called=false;
  const runtime=createRuntime({env:{},egteClient:{},modelClient:{configured:true,async analyze(){called=true;throw new Error(secret);}}});
  const missing=await callTool(runtime,'novel_suggest_rewrites',{workTitle:'作品',chapters:[{title:'一章',content,fragments:[]}]});
  assert.equal(missing.structuredContent.error.code,'REWRITE_SOURCE_REQUIRED');assert.equal(called,false);
  const error=await callTool({status:async()=>{throw new Error(secret);}},'text_service_status',{});
  assert.equal(error.structuredContent.error.code,'INTERNAL_ERROR');assert.equal(JSON.stringify(error).includes(secret),false);
});

test('代理导入在读取到超限内容时立即停止，保留原有安全地址校验',async()=>{
  let cancelled=false;
  const body=new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(20));},cancel(){cancelled=true;}});
  const request=createProxiedPageRequest(async()=>new Response(body,{headers:{'content-type':'text/html'}}));
  await assert.rejects(()=>request({url:new URL('https://news.example/article')},{timeoutMs:1000,maxBytes:10}),error=>error.code==='RESPONSE_TOO_LARGE');
  assert.equal(cancelled,true);
});
