// 将提交中的独立扩展接入现有八工具服务，保留原八工具的定义与处理器。
// 只生成两个入口适配文件；quality-extension/current 指向完整的提交源码包。
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const name = 'novel_suggest_quality_rewrites';
function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('共享服务源码与预期不符，请先逐处核对差异。');
  return source.replace(anchor, replacement);
}

export function integrateSharedTools(source) {
  if (source.includes('quality-extension/current')) throw new Error('共享扩展已经接入，请使用已有发布流程更新。');
  const imports = `import { callTool as callQualityExtension, toolDefinitions as extensionTools } from '../../quality-extension/current/src/mcp/tools.mjs';\nimport { attachQualityRewriteSources } from '../../quality-extension/current/src/mcp/quality-rewrites.mjs';\n`;
  source = replaceOnce(source,
    "    return toolSuccess(presentAnalysis(result, { section: 'quality' }));",
    "    const presented = presentAnalysis(result, { section: 'quality' });\n    presented.data.quality = attachQualityRewriteSources(novelChapters(args), presented.data.quality);\n    return toolSuccess(presented);");
  source = replaceOnce(source, 'export async function callTool(runtime, name, args = {}) {',
    `toolDefinitions.push(extensionTools.find(tool => tool.name === '${name}'));\nhandlers.${name} = (runtime, args) => callQualityExtension(runtime, '${name}', args);\n\nexport async function callTool(runtime, name, args = {}) {`);
  return imports + source;
}

export function integrateSharedApp(source) {
  if (source.includes('quality-extension/current')) throw new Error('共享扩展已经接入，请使用已有发布流程更新。');
  return `import { qualityRewriteInputShape } from '../../quality-extension/current/src/mcp/app.mjs';\n` + replaceOnce(source,
    'export function createMcpServer(runtime) {',
    `inputShapes.${name} = qualityRewriteInputShape;\n\nexport function createMcpServer(runtime) {`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [serviceRoot, outputRoot] = process.argv.slice(2);
  if (!serviceRoot || !outputRoot) throw new Error('请提供现有服务目录和适配文件输出目录。');
  const input = path.resolve(serviceRoot, 'src/mcp');
  const output = path.resolve(outputRoot);
  if (input === output) throw new Error('先输出到审阅目录，不能直接覆盖运行中的入口。');
  const tools = integrateSharedTools(await readFile(path.join(input, 'tools.mjs'), 'utf8'));
  const app = integrateSharedApp(await readFile(path.join(input, 'app.mjs'), 'utf8'));
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, 'tools.mjs'), tools);
  await writeFile(path.join(output, 'app.mjs'), app);
  console.log('Prepared two shared MCP adapter files.');
}
