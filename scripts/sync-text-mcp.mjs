import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
export const TEXT_MCP_CORE_FILES=Object.freeze([
  'ai-segmentation.js','ai-aggregation.js','news-novel-ai-input.js','egte-client.js',
  'model-client.js','quality-editor-rules.js','segmentation.js','service.js','text-analysis-error.js',
  'news-import.js','novel-import.js','novel-platforms.js','mineru-html-fallback.js','browser-render-fallback.js',
]);
export const TEXT_MCP_LICENSE_FILES=Object.freeze([
  'THIRD_PARTY_NOTICES.md',
  'third_party/novel-editing/sources.json',
  ...['calliope-writing-skills','chinese-webnovel-skills'].flatMap(name=>['LICENSE','SKILL.md'].map(file=>`third_party/novel-editing/${name}/${file}`)),
]);

// 仅开发时同步副本。MCP部署目录内部不依赖网页或仓库外的运行时代码。
export function portableTextCore(file,source){
  let text=source.replace(/\r\n/gu,'\n');
  if(file==='service.js'){
    const external="import { NotImplementedError } from '../../server/errors.js';\n";
    const unsupported='throw new NotImplementedError(scenario.api.operationId);';
    if(!text.includes(external)||!text.includes(unsupported))throw new Error('文本服务入口已变化，请核对MCP独立适配。');
    text=text.replace(external,'').replace(unsupported,"throw new TextAnalysisError('NOT_IMPLEMENTED', '该场景不在新闻与网文检测范围内。', 501);");
  }
  return text;
}

export async function syncTextMcp({check=false}={}){
  const stale=[];
  for(const file of TEXT_MCP_CORE_FILES){
    const expected=portableTextCore(file,await readFile(path.join(root,'src/modules/text',file),'utf8'));
    const target=path.join(root,'mcp/src/core',file);
    if(check){
      const actual=await readFile(target,'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});
      if(actual.replace(/\r\n/gu,'\n')!==expected)stale.push(file);
    }else{
      await mkdir(path.dirname(target),{recursive:true});await writeFile(target,expected);
    }
  }
  for(const file of TEXT_MCP_LICENSE_FILES){
    let expected=(await readFile(path.join(root,file),'utf8')).replace(/\r\n/gu,'\n');
    if(file==='THIRD_PARTY_NOTICES.md')expected=expected.replaceAll('src/modules/text/','src/core/');
    const target=path.join(root,'mcp',file);
    if(check){if((await readFile(target,'utf8').catch(()=>'' )).replace(/\r\n/gu,'\n')!==expected)stale.push(file);}
    else{await mkdir(path.dirname(target),{recursive:true});await writeFile(target,expected);}
  }
  if(stale.length)throw new Error(`MCP核心副本未同步：${stale.join('、')}。请运行 npm run sync:mcp:core。`);
  return TEXT_MCP_CORE_FILES.length;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const check=process.argv.includes('--check');
  const count=await syncTextMcp({check});console.log(`MCP core ${check?'checked':'synced'}: ${count} files.`);
}
