# 新闻与网文检测服务

这个目录同时提供新闻、网文的 HTTP 接口和 MCP，可以单独拿走部署。它不包含页面，也不调用仓库里的原有网关。句级检测、审校、重复水稿和改写共用同一份编排和同一组队列。

句级检测继续请求现有 EGTE 的 `POST /api/v1/infer/batch`。三审三校、重复与水稿、改写继续请求现有 DeepSeek。EGTE 端口只供本服务内部调用。

送检前按清洗后的 Unicode 文字和数字计数。每个实际送检片段至少 50 个有效字；不足时持续合并同篇/同章的相邻较短上下文，等长优先前文，可以跨段但不能跨章。标点、符号、空白和 emoji 不计入这 50 字。正常长句最多按 100 字切分，补足 50 字的合并不受两句或 100 字限制。调用方传入的短片段也会再次补齐。整篇或整章仍不足 50 字时不调用 EGTE，保留无法评分状态。`inputCharacterCount` 为实际送检有效字数，`characterCount` 仍用于原有长度加权；得分属于合并片段。

## 两套入口

HTTP 适合放到服务器上。`node src/start.mjs` 先启动内部服务，再启动对外代理。内部服务默认监听 `127.0.0.1:8088`，代理默认监听 `127.0.0.1:8080`。调用方访问代理，并在 `Authorization: Bearer` 中携带 `SERVICE_AUTH_TOKEN`。旧的 `API_AUTH_TOKEN` 和 `MCP_AUTH_TOKEN` 仍然有效。

代理只放行这些路径。8 个单项 REST 接口提供 9 个 MCP 工具，AI 改写和水稿优化共用改写路径：

- `GET /api/v1/text/status`：查看 EGTE、DeepSeek 和可选导入服务是否可用。对应 `text_service_status`。
- `POST /api/v1/text/news/import`：提取公开新闻正文，不检测。对应 `news_import_article`。
- `POST /api/v1/text/news/ai-risk`：新闻句级 AI 检测。对应 `news_detect_ai`。
- `POST /api/v1/text/news/proofreading`：新闻三审三校。对应 `news_proofread`。
- `POST /api/v1/text/novel/import`：提取公开章节正文，一次一章，不检测。对应 `novel_import_chapter`。
- `POST /api/v1/text/novel/ai-risk`：网文句级 AI 检测，并在各章结果中返回内容哈希。对应 `novel_detect_ai`。
- `POST /api/v1/text/novel/quality`：重复叙述和水稿检查。`checks` 可只选 `repetition` 或 `padding`，省略时两项都做。对应 `novel_detect_quality`。
- `POST /api/v1/text/novel/rewrite`：只返回改写建议。对应 `novel_suggest_rewrites`；`source: "quality"` 对应 `novel_suggest_quality_rewrites`。
- `POST /api/v1/text/news`：新闻综合入口。`checks` 可选 `ai-risk` 与 `proofreading`，一次请求可以同时做。
- `POST /api/v1/text/novel`：网文综合入口。`checks` 可选 `ai-risk`、`repetition`、`padding`。`action` 为 `rewrite` 时只返回改写建议。
- `POST /mcp`：同一套能力的 9 个 MCP 工具。

本地 MCP 客户端使用标准输入输出，不需要令牌：

```sh
node src/stdio.mjs
```

标准输入输出只传递 MCP 消息。

## 队列与部署

EGTE、DeepSeek 和网页导入各有一条有界队列。默认同时处理数和排队长度分别是 2/8、4/16、4/16。队列满时返回繁忙。一次请求如果同时做句级检测和模型任务，会按这个顺序占用对应队列。每个进程只计算自己的额度。

标准输入输出入口默认使用本地 profile，每条队列为 1/1、排队等待 2 秒；HTTP 默认等待 30 秒。显式 SERVICE/API/MCP 队列配置优先生效，旧 `MCP_HOST`、`MCP_PORT` 可继续指定对外代理地址。

导入请求最大 16 KB，检测请求最大 4 MB，代理层最大 8 MB。HTTP 和代理超时为 30 分钟。服务不保存稿件和版本。

配置见 `.env.example`。正式环境把 `deploy/nginx.conf` 放在代理之前，由它提供 HTTPS、请求体限制和连接数限制。

```sh
cd news-article-service
npm ci
node src/start.mjs
```

镜像只包含这个目录，默认启动 HTTP 入口并只暴露 8080：

```sh
docker build -t news-article-service .
docker run --rm -p 127.0.0.1:8080:8080 --env-file .env news-article-service
```

同一镜像也可以改命令，在本机以标准输入输出运行 MCP，并用宿主机网络访问 EGTE：

```sh
docker run -i --rm --network host --env-file .env --entrypoint node news-article-service src/stdio.mjs
```

## 兼容性与结果

MCP 协议服务名继续为 `aigcdetect-text`，原八个工具名不变，新增 `novel_suggest_quality_rewrites`。`src/mcp/` 为工具、协议和结果的共同实现，原 `src/tools.mjs`、`src/mcp-app.mjs`、`src/present.mjs` 保留转出兼容。HTTP 使用无会话 JSON 响应，`GET /mcp` 返回 405，不提供持久事件流。

小说改写必须传回检测结果的 `contentHash`；缺失或正文变化即拒绝。REST 改写支持 `source: "quality"`，与网页共用水稿证据校验、局部替换及明确冗余删除规则。MCP `novel_suggest_rewrites` 继续接收 AI 风险片段；水稿优化先调用 `novel_detect_quality`，再把 `quality.chapterResults` 的本章 `contentHash` 与 `fragments` 交给 `novel_suggest_quality_rewrites`，无需 AI 检测。调用步骤见[水稿优化 MCP](QUALITY_REWRITES.md)。服务仅生成建议，不保存章节版本或覆盖正文；接受、隐藏、恢复等状态由网页维护。

`detail: "full"` 保留句级/段落得分与原文位置、模型版本、阈值和输入有效字数；新闻审校保留六阶段检查内容与问题。健康探测要求成功 HTTP 响应，健康接口还须就绪；模型探测携带鉴权访问 `/models`，401/404 不算可用。该探测不能代替一次真实模型生成验证。

第三方编辑规则的 MIT 许可、固定来源及完整声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 `third_party/`。这些文件随源码包和 Docker 镜像分发，不需要在功能页显示。
