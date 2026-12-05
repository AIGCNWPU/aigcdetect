import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { callTool, toolDefinitions } from './tools.mjs';

const chapterFields = {
  id: z.string().optional(),
  title: z.string().min(1).max(120),
  content: z.string().min(1).max(100000),
  platform: z.string().optional(),
  language: z.enum(['zh', 'en']).optional(),
};

function rewriteShape(labels, { quality = false } = {}) {
  return {
    workTitle: z.string().min(1).max(120),
    chapters: z.array(z.object({
      id: z.string().optional(),
      title: z.string().min(1).max(120),
      content: z.string().min(1).max(100000),
      version: z.number().int().optional(),
      contentHash: z.string().regex(/^[a-f0-9]{64}$/),
      fragments: z.array(z.object({
        fragmentId: z.string().optional(),
        start: z.number().int(),
        end: z.number().int(),
        text: z.string(),
        label: z.enum(labels),
        ...(quality ? { guidance: z.string().max(1200).optional() } : {}),
      })).min(1).max(200),
    })).min(1).max(20),
  };
}

export const qualityRewriteInputShape = rewriteShape(['repetition', 'padding'], { quality: true });

const inputShapes = {
  text_service_status: {},
  news_import_article: { url: z.string() },
  news_detect_ai: {
    title: z.string().min(1).max(120),
    content: z.string().min(1).max(50000),
    language: z.enum(['zh', 'en']).optional(),
    detail: z.enum(['compact', 'full']).optional(),
  },
  news_proofread: { title: z.string().min(1).max(120), content: z.string().min(1).max(50000) },
  novel_import_chapter: { url: z.string() },
  novel_detect_ai: {
    workTitle: z.string().min(1).max(120),
    language: z.enum(['zh', 'en']).optional(),
    detail: z.enum(['compact', 'full']).optional(),
    chapters: z.array(z.object(chapterFields)).min(1).max(20),
  },
  novel_detect_quality: {
    workTitle: z.string().min(1).max(120),
    checks: z.array(z.enum(['repetition', 'padding'])).optional(),
    chapters: z.array(z.object({
      id: z.string().optional(),
      title: z.string().min(1).max(120),
      content: z.string().min(1).max(100000),
      platform: z.string().optional(),
    })).min(1).max(20),
  },
  novel_suggest_rewrites: rewriteShape(['ai', 'suspected-ai']),
  novel_suggest_quality_rewrites: qualityRewriteInputShape,
};

export function createMcpServer(runtime) {
  const server = new McpServer({ name: 'aigcdetect-text', version: '1.0.0' });
  for (const tool of toolDefinitions) {
    const inputSchema = inputShapes[tool.name];
    if (!inputSchema) throw new Error(`工具 ${tool.name} 缺少参数定义。`);
    server.registerTool(tool.name, { description: tool.description, inputSchema }, async args => callTool(runtime, tool.name, args || {}));
  }
  return server;
}
