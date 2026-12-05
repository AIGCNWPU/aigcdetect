# 水稿优化 MCP

`novel_suggest_quality_rewrites` 为重复或水稿片段生成局部优化建议，复用网页现有的质量编辑规则和许可声明。原八个工具及 AI 改写的调用方式保持兼容。

## 调用顺序

1. 调用 `novel_detect_quality`。输入 `workTitle` 和 `chapters`；每章可包含 `id`，必须包含 `title`、`content`。`checks` 可填 `repetition`、`padding`，默认两项。
2. 在返回的 `structuredContent.quality.chapterResults` 中找到本章。保留其 `chapterId`、`contentHash` 和 `fragments`，并保留送检时的完整正文。
3. 用户要求优化时，调用 `novel_suggest_quality_rewrites`。每章的 `id` 对应结果的 `chapterId`，`contentHash` 与 `fragments` 原样传回；`content` 使用同一轮送检的完整正文。
4. 查看 `structuredContent.proposals` 中的 `before`、`after`、`reason`。只生成建议，不自动接受或改写正文。明确冗余可返回 `operation: "delete"` 和空字符串 `after`。

`fragments` 是已回查原文并转换为整章 UTF-16 位置的证据片段，字段包含 `fragmentId`、`start`、`end`、`text`、`label` 和可选 `guidance`。标签只允许 `repetition` 或 `padding`；重叠证据合并，重复内容的首处保留。空片段表示该章没有可优化的证据，不应制造标签或位置。

## 检测示例

```json
{
  "workTitle": "测试作品",
  "checks": ["repetition", "padding"],
  "chapters": [{
    "id": "c1",
    "title": "第一章",
    "content": "这里填写需要检查的完整章节正文。"
  }]
}
```

## 通过 MCP SDK 串联

下面的 `client` 是已连接该服务的 MCP SDK 客户端；`chapters` 是本次送检的原始章节数组。

```js
const checked = await client.callTool({
  name: 'novel_detect_quality', arguments: { workTitle, chapters },
});
if (checked.isError) throw new Error('质量检测失败');
const selected = checked.structuredContent.quality.chapterResults
  .filter(chapter => chapter.fragments.length);
const requestChapters = selected.map(result => {
  const original = chapters.find((chapter, index) =>
    (chapter.id?.trim().slice(0, 80) || `chapter-${index + 1}`) === result.chapterId);
  return {
    id: result.chapterId, title: original.title, content: original.content,
    contentHash: result.contentHash, fragments: result.fragments,
  };
});
if (!requestChapters.length) throw new Error('没有可优化的重复或水稿片段');
const proposed = await client.callTool({
  name: 'novel_suggest_quality_rewrites',
  arguments: { workTitle, chapters: requestChapters },
});
if (proposed.isError) throw new Error('优化建议生成失败');
console.log(proposed.structuredContent.proposals);
```

## 校验与接入

- 缺失哈希返回 `REWRITE_SOURCE_REQUIRED`；正文、哈希或原文范围变化返回 `STALE_REWRITE_SOURCE`，需重新检测。
- 证据不可越界、重叠或串到其他章节；错误标签不会交给优化模型。
- 检测与优化仅使用模型队列，无需等待或调用 EGTE AI 检测；模型 Key 仍由后端私有配置管理。
- REST 仍使用 `/api/v1/text/novel/rewrite`，请求体增加 `source: "quality"`。REST 和 MCP 的章节参数名分别为 `localId` 和 `id`。
- 部署新版后，MCP `tools/list` 应返回九个工具。百炼已有 HTTP MCP 连接需要重新读取工具清单；无需逐个注册 API 插件。
- 共享服务器可以使用 `deploy/shared-extension.mjs` 生成入口适配，把第九个工具接入原进程。原八工具的定义、处理器和共享核心保留；新工具使用提交内的编辑核心。
- `SERVICE_QUALITY_MODEL_API_KEY`、`SERVICE_QUALITY_MODEL_API_URL`、`SERVICE_QUALITY_MODEL_NAME` 和 `SERVICE_QUALITY_MODEL_MAX_OUTPUT_TOKENS` 可单独指定新增工具的模型。它有独立的单并发队列，不占用原八工具的模型队列。
- 原 MCP 地址和鉴权保持不变；更新同一进程需要一次短暂重启，发布前应备份并等待在途请求结束。原有临时公网地址仍受临时隧道的生命周期限制。
