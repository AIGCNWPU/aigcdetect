import { segmentText } from '../core/segmentation.js';
import { contentHash } from '../runtime.mjs';
import { randomUUID } from 'node:crypto';
import { createTextModelClient } from '../core/model-client.js';
import { runTextScenario } from '../core/service.js';
import { createLimiter } from '../limit.mjs';

const qualityRuntimes = new WeakMap();

// 共享服务器可给新增工具单独配置模型凭据；原八工具继续使用原运行时。
export function runQualityRewrite(runtime, payload) {
  let quality = qualityRuntimes.get(runtime);
  if (!quality) {
    const env = runtime.env || {};
    const modelClient = env.SERVICE_QUALITY_MODEL_API_KEY ? createTextModelClient({
      env: {
        ...env,
        TEXT_MODEL_API_KEY: env.SERVICE_QUALITY_MODEL_API_KEY,
        TEXT_MODEL_API_URL: env.SERVICE_QUALITY_MODEL_API_URL || env.TEXT_MODEL_API_URL,
        TEXT_MODEL_NAME: env.SERVICE_QUALITY_MODEL_NAME || env.TEXT_MODEL_NAME,
        TEXT_MODEL_MAX_OUTPUT_TOKENS: env.SERVICE_QUALITY_MODEL_MAX_OUTPUT_TOKENS || env.TEXT_MODEL_MAX_OUTPUT_TOKENS,
      },
      fetchImpl: runtime.fetchImpl,
    }) : runtime.modelClient;
    quality = { modelClient, limit: createLimiter({ concurrency: 1, queueLength: 1, waitMs: 2000 }) };
    qualityRuntimes.set(runtime, quality);
  }
  return quality.limit(() => runTextScenario({ id: 'novel' }, payload, {
    requestId: randomUUID(), modelClient: quality.modelClient, egteClient: runtime.egteClient, logger: runtime.logger || console,
  }));
}

// 质量报告中的位置相对于段落；改写服务需要整章 UTF-16 位置。
// 与网页复核保持相同的证据回查、保留首处重复和重叠范围合并规则。
export function qualityRewriteFragments(chapter, result) {
  const paragraphs = segmentText(chapter.content, { virtualParagraphChars: 900 });
  const ranges = [];
  for (const finding of result.findings || []) {
    if (!['repetition', 'padding'].includes(finding.type)) continue;
    const references = finding.references || [];
    const targets = finding.type === 'repetition' && references.length > 1 ? references.slice(1) : references;
    for (const reference of targets) {
      if (reference.chapterId !== chapter.id) continue;
      const paragraph = paragraphs.find(item => item.paragraphIndex === reference.paragraphIndex);
      if (!paragraph || !Number.isInteger(reference.start) || !Number.isInteger(reference.end)
          || reference.start < 0 || reference.end <= reference.start || reference.end > paragraph.text.length) continue;
      const start = paragraph.start + reference.start;
      const end = paragraph.start + reference.end;
      if (!reference.quote || chapter.content.slice(start, end) !== reference.quote) continue;
      ranges.push({ start, end, label: finding.type, guidance: [finding.message, finding.suggestion].filter(Boolean).join('；') });
    }
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range.start < previous.end) {
      previous.end = Math.max(previous.end, range.end);
      previous.guidance += '；' + range.guidance;
    } else merged.push({ ...range });
  }
  return merged.map((range, index) => ({
    ...range,
    fragmentId: `quality-${index + 1}`,
    text: chapter.content.slice(range.start, range.end),
    guidance: range.guidance.slice(0, 1200),
  }));
}

export function attachQualityRewriteSources(chapters, quality) {
  const sources = new Map(chapters.map((chapter, index) => [
    typeof chapter.localId === 'string' && chapter.localId.trim() ? chapter.localId.trim().slice(0, 80) : `chapter-${index + 1}`,
    chapter,
  ]));
  return {
    ...quality,
    chapterResults: (quality.chapterResults || []).map(result => {
      const chapter = sources.get(result.chapterId);
      if (!chapter) return result;
      return {
        ...result,
        contentHash: contentHash(chapter.content),
        fragments: qualityRewriteFragments({ id: result.chapterId, content: chapter.content }, result),
      };
    }),
  };
}
