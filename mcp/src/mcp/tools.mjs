import { NovelImportError } from '../core/novel-import.js';
import { TextAnalysisError } from '../core/text-analysis-error.js';
import { runWithLanes } from '../limit.mjs';
import { contentHash } from '../runtime.mjs';
import { attachQualityRewriteSources, runQualityRewrite } from './quality-rewrites.mjs';
import { presentAnalysis, presentImport, presentRewrite, presentStatus } from './present.mjs';

const NEWS_SCENARIO = { id: 'news' };
const NOVEL_SCENARIO = { id: 'novel' };

function requiredString(value, message) {
  if (typeof value !== 'string' || !value.trim()) throw new TextAnalysisError('INVALID_REQUEST', message, 400);
  return value;
}

function chapterList(value) {
  if (!Array.isArray(value) || !value.length) throw new TextAnalysisError('INVALID_REQUEST', '请至少提交一个章节。', 400);
  return value;
}

function detailOf(value) {
  return value === 'full' ? 'full' : 'compact';
}

function toolSuccess(result) {
  return {
    content: [{ type: 'text', text: result.summary || '已完成。' }],
    structuredContent: result.data,
  };
}

export function toolFailure(error) {
  const exposed = (error instanceof TextAnalysisError || error instanceof NovelImportError) && error.expose !== false;
  const code = exposed ? error.code : 'INTERNAL_ERROR';
  const status = exposed && Number.isInteger(error.status) ? error.status : 500;
  const message = exposed ? error.message : '工具调用失败，请检查服务端日志。';
  return {
    isError: true,
    content: [{ type: 'text', text: `${code}：${message}` }],
    structuredContent: { error: { code, message, status } },
  };
}

function rewriteToolDefinition(name, description, labels, { quality = false } = {}) {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      required: ['workTitle', 'chapters'],
      properties: {
        workTitle: { type: 'string' },
        chapters: {
          type: 'array',
          items: {
            type: 'object',
            required: ['title', 'content', 'contentHash', 'fragments'],
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              content: { type: 'string' },
              version: { type: 'integer' },
              contentHash: { type: 'string', pattern: '^[a-f0-9]{64}$', description: '必须传回上次检测的章节哈希，正文变化后需重新检测。' },
              fragments: {
                type: 'array',
                minItems: 1,
                maxItems: 200,
                items: {
                  type: 'object',
                  required: ['start', 'end', 'text', 'label'],
                  properties: {
                    fragmentId: { type: 'string' },
                    start: { type: 'integer' },
                    end: { type: 'integer' },
                    text: { type: 'string' },
                    label: { type: 'string', enum: labels },
                    ...(quality ? { guidance: { type: 'string', maxLength: 1200, description: '质量检测返回的优化依据，随片段原样传回。' } } : {}),
                  },
                },
              },
            },
          },
        },
      },
      additionalProperties: false,
    },
  };
}

export const toolDefinitions = [
  {
    name: 'text_service_status',
    description: '查看句级检测服务、文本模型，以及可选的网页解析服务是否可用。不返回密钥、地址或上游正文。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'news_import_article',
    description: '从公开新闻网页提取标题和正文。不绕过登录、付费或验证码，也不自动开始检测。',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: { url: { type: 'string', description: '公开新闻页的 http 或 https 链接' } },
      additionalProperties: false,
    },
  },
  {
    name: 'news_detect_ai',
    description: '对新闻正文做句级 AI 检测。调用方只提交标题和正文。默认只返回全文判断、未校准得分和 AI 或疑似 AI 片段。',
    inputSchema: {
      type: 'object',
      required: ['title', 'content'],
      properties: {
        title: { type: 'string' },
        content: { type: 'string' },
        language: { type: 'string', enum: ['zh', 'en'] },
        detail: { type: 'string', enum: ['compact', 'full'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'news_proofread',
    description: '对新闻正文执行初审、复审、终审、一校、二校和三校，返回有原文依据的问题和修改建议。',
    inputSchema: {
      type: 'object',
      required: ['title', 'content'],
      properties: { title: { type: 'string' }, content: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'novel_import_chapter',
    description: '从公开小说章节页提取作品名、章节标题和正文。一次一章，不绕过访问限制，也不自动开始检测。',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: { url: { type: 'string', description: '公开单章节页的 http 或 https 链接' } },
      additionalProperties: false,
    },
  },
  {
    name: 'novel_detect_ai',
    description: '对一章或多章网文做句级 AI 检测。跨章比较只覆盖同一次提交的章节。默认返回各章风险片段和内容哈希。',
    inputSchema: {
      type: 'object',
      required: ['workTitle', 'chapters'],
      properties: {
        workTitle: { type: 'string' },
        language: { type: 'string', enum: ['zh', 'en'] },
        detail: { type: 'string', enum: ['compact', 'full'] },
        chapters: {
          type: 'array',
          items: {
            type: 'object',
            required: ['title', 'content'],
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              content: { type: 'string' },
              platform: { type: 'string' },
              language: { type: 'string', enum: ['zh', 'en'] },
            },
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'novel_detect_quality',
    description: '检查网文的重复叙述和水稿。默认两项都做。各章返回内容哈希和可交给水稿优化工具的证据片段；只提交一章时不表示已做跨章比较。',
    inputSchema: {
      type: 'object',
      required: ['workTitle', 'chapters'],
      properties: {
        workTitle: { type: 'string' },
        checks: { type: 'array', items: { type: 'string', enum: ['repetition', 'padding'] } },
        chapters: {
          type: 'array',
          items: {
            type: 'object',
            required: ['title', 'content'],
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              content: { type: 'string' },
              platform: { type: 'string' },
            },
          },
        },
      },
      additionalProperties: false,
    },
  },
  rewriteToolDefinition('novel_suggest_rewrites',
    '根据上一次小说 AI 检测得到的 AI 或疑似 AI 片段生成替换建议。正文与当时检测内容不一致时拒绝生成。只返回建议，不修改原文。',
    ['ai', 'suspected-ai']),
  rewriteToolDefinition('novel_suggest_quality_rewrites',
    '为已完成重复或水稿检测的小说章节生成局部优化建议。先调用 novel_detect_quality，再传回 quality.chapterResults 对应章节的 contentHash 和 fragments。无需 AI 检测；只返回建议，不修改正文。',
    ['repetition', 'padding'], { quality: true }),
];

// 两种入口的说明共用这些上限；实际输入也由SDK和核心服务分别校验。
for(const tool of toolDefinitions){
  const properties=tool.inputSchema.properties;
  for(const key of ['title','workTitle'])if(properties[key])Object.assign(properties[key],{minLength:1,maxLength:120});
  if(properties.content)Object.assign(properties.content,{minLength:1,maxLength:50000});
  if(properties.chapters){
    Object.assign(properties.chapters,{minItems:1,maxItems:20});
    const chapter=properties.chapters.items;
    Object.assign(chapter.properties.title,{minLength:1,maxLength:120});
    Object.assign(chapter.properties.content,{minLength:1,maxLength:100000});
  }
}

function newsMaterial(args) {
  return {
    title: requiredString(args.title, '请提供稿件标题。').trim(),
    content: requiredString(args.content, '请提供稿件正文。'),
    ...(args.language ? { language: args.language } : {}),
  };
}

function novelChapters(args) {
  return chapterList(args.chapters).map(chapter => ({
    localId: typeof chapter?.id === 'string' ? chapter.id : undefined,
    title: chapter?.title,
    content: chapter?.content,
    ...(chapter?.platform ? { platform: chapter.platform } : {}),
    ...(chapter?.language ? { language: chapter.language } : {}),
  }));
}

async function suggestRewrites(runtime, args, source = 'ai') {
  const chapters = chapterList(args.chapters).map(chapter => {
    const content = requiredString(chapter?.content, '请提供章节正文。');
    const actual = contentHash(content);
    if (typeof chapter.contentHash !== 'string' || !chapter.contentHash.trim()) throw new TextAnalysisError('REWRITE_SOURCE_REQUIRED', '请传回上一次检测的章节内容哈希。', 422);
    if (chapter.contentHash.trim() !== actual) {
      throw new TextAnalysisError('STALE_REWRITE_SOURCE', `章节“${chapter.title || ''}”已修改，请重新检测后再生成建议。`, 409);
    }
    return { localId: chapter.id, title: chapter.title, version: chapter.version, content, contentHash: actual, fragments: chapter.fragments };
  });
  const payload = {
    action: 'rewrite',
    ...(source === 'quality' ? { source } : {}),
    work: { title: requiredString(args.workTitle, '请提供作品名称。').trim() },
    chapters,
  };
  const result = source === 'quality' ? await runQualityRewrite(runtime, payload)
    : await runWithLanes(runtime.limiters, ['model'], () => runtime.analyzeDirect(NOVEL_SCENARIO, payload));
  return toolSuccess(presentRewrite(result));
}

const handlers = {
  async text_service_status(runtime) {
    return toolSuccess(presentStatus(await runtime.status()));
  },
  async news_import_article(runtime, args) {
    const url = requiredString(args.url, '请提供新闻网页链接。').trim();
    const result = await runWithLanes(runtime.limiters, ['import'], () => runtime.importNewsDirect(url));
    return toolSuccess(presentImport(result, 'news'));
  },
  async news_detect_ai(runtime, args) {
    const result = await runWithLanes(runtime.limiters, ['egte'], () => runtime.analyzeDirect(NEWS_SCENARIO, {
      action: 'analyze',
      material: newsMaterial(args),
      checks: ['ai-risk'],
    }));
    return toolSuccess(presentAnalysis(result, { detail: detailOf(args.detail), section: 'ai' }));
  },
  async news_proofread(runtime, args) {
    const result = await runWithLanes(runtime.limiters, ['model'], () => runtime.analyzeDirect(NEWS_SCENARIO, {
      action: 'analyze',
      material: newsMaterial(args),
      checks: ['proofreading'],
    }));
    return toolSuccess(presentAnalysis(result, { section: 'proofreading' }));
  },
  async novel_import_chapter(runtime, args) {
    const url = requiredString(args.url, '请提供章节网页链接。').trim();
    const result = await runWithLanes(runtime.limiters, ['import'], () => runtime.importNovelDirect(url));
    return toolSuccess(presentImport(result, 'novel'));
  },
  async novel_detect_ai(runtime, args) {
    const chapters = novelChapters(args);
    const result = await runWithLanes(runtime.limiters, ['egte'], () => runtime.analyzeDirect(NOVEL_SCENARIO, {
      action: 'analyze',
      work: { title: requiredString(args.workTitle, '请提供作品名称。').trim(), ...(args.language ? { language: args.language } : {}) },
      chapters,
      checks: ['ai-risk'],
    }));
    const presented = presentAnalysis(result, { detail: detailOf(args.detail), section: 'ai' });
    const hashes = new Map(chapters.map((chapter, index) => [chapter.localId || `chapter-${index + 1}`, contentHash(chapter.content)]));
    for (const chapter of presented.data.aiRisk?.chapters || []) chapter.contentHash = hashes.get(chapter.chapterId);
    return toolSuccess(presented);
  },
  async novel_detect_quality(runtime, args) {
    const checks = Array.isArray(args.checks) && args.checks.length ? args.checks : ['repetition', 'padding'];
    const chapters = novelChapters(args);
    const result = await runWithLanes(runtime.limiters, ['model'], () => runtime.analyzeDirect(NOVEL_SCENARIO, {
      action: 'analyze',
      work: { title: requiredString(args.workTitle, '请提供作品名称。').trim() },
      chapters,
      checks,
    }));
    return toolSuccess(presentAnalysis({ ...result, quality: attachQualityRewriteSources(chapters, result.quality) }, { section: 'quality' }));
  },
  async novel_suggest_rewrites(runtime, args) {
    return suggestRewrites(runtime, args);
  },
  async novel_suggest_quality_rewrites(runtime, args) {
    return suggestRewrites(runtime, args, 'quality');
  },
};

export async function callTool(runtime, name, args = {}) {
  const handler = handlers[name];
  if (!handler) return toolFailure(new TextAnalysisError('NOT_FOUND', '工具不存在。', 404));
  try {
    return await handler(runtime, args);
  } catch (error) {
    return toolFailure(error);
  }
}
