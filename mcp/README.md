# 新闻与网文检测服务

这个目录同时提供新闻、网文的 HTTP 接口和 MCP，可以单独拿走部署。它不包含页面，也不调用仓库里的原有网关。句级检测、审校、重复水稿和改写共用同一份编排和同一组队列。

句级检测继续请求现有 EGTE 的 `POST /api/v1/infer/batch`。三审三校、重复与水稿、改写继续请求现有 DeepSeek。EGTE 端口只供本服务内部调用。

送检前按清洗后的 Unicode 文字和数字计数。不足 20 字的片段会与同一篇新闻或同一章里相邻较短的上下文继续合并，长度相同时优先并入前文，不能跨章节。标点、符号、空白和 emoji 不计入这 20 字。长句仍最多按 100 字切分；为补足 20 字而做的合并不受两句或 100 字限制。20 到 29 字的单句仍按原来的成对规则合并。服务端会再次补合并调用方提交的短片段。整篇或整章补齐后仍不足 20 字时不调用 EGTE。每条句级结果增加 `inputCharacterCount`，表示实际送检的有效字数；原来的 `characterCount` 仍用于长度加权。合并片段的得分属于整段。

## 两套入口

HTTP 适合放到服务器上。`node src/start.mjs` 先启动内部服务，再启动对外代理。内部服务默认监听 `127.0.0.1:8088`，代理默认监听 `127.0.0.1:8080`。调用方访问代理，并在 `Authorization: Bearer` 中携带 `SERVICE_AUTH_TOKEN`。旧的 `API_AUTH_TOKEN` 和 `MCP_AUTH_TOKEN` 仍然有效。

代理只放行这些路径。前 8 个与 MCP 工具一一对应：

- `GET /api/v1/text/status`：查看 EGTE、DeepSeek 和可选导入服务是否可用。对应 `text_service_status`。
- `POST /api/v1/text/news/import`：提取公开新闻正文，不检测。对应 `news_import_article`。
- `POST /api/v1/text/news/ai-risk`：新闻句级 AI 检测。对应 `news_detect_ai`。
- `POST /api/v1/text/news/proofreading`：新闻三审三校。对应 `news_proofread`。
- `POST /api/v1/text/novel/import`：提取公开章节正文，一次一章，不检测。对应 `novel_import_chapter`。
- `POST /api/v1/text/novel/ai-risk`：网文句级 AI 检测，并在各章结果中返回内容哈希。对应 `novel_detect_ai`。
- `POST /api/v1/text/novel/quality`：重复叙述和水稿检查。`checks` 可只选 `repetition` 或 `padding`，省略时两项都做。对应 `novel_detect_quality`。
- `POST /api/v1/text/novel/rewrite`：只返回改写建议。对应 `novel_suggest_rewrites`。
- `POST /api/v1/text/news`：新闻综合入口。`checks` 可选 `ai-risk` 与 `proofreading`，一次请求可以同时做。
- `POST /api/v1/text/novel`：网文综合入口。`checks` 可选 `ai-risk`、`repetition`、`padding`。`action` 为 `rewrite` 时只返回改写建议。
- `/mcp`：同一套能力的 8 个 MCP 工具。

本地 MCP 客户端使用标准输入输出，不需要令牌：

```sh
node src/stdio.mjs
```

标准输入输出只传递 MCP 消息。

## 队列与部署

EGTE、DeepSeek 和网页导入各有一条有界队列。默认同时处理数和排队长度分别是 2/8、4/16、4/16。队列满时返回繁忙。一次请求如果同时做句级检测和模型任务，会按这个顺序占用对应队列。每个进程只计算自己的额度。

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
