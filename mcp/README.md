# 新闻与网文检测 MCP

这个目录把新闻稿检测和网文检测封装成独立的 MCP 服务。学术论文、图片、视频和音频不在这里。目录可以单独拿走安装和部署，不依赖仓库里的页面代码。

句级 AI 检测继续使用现有 EGTE 服务。新闻三审三校、网文重复与水稿、改写建议继续使用现有 DeepSeek。服务自己完成切句、审校编排和网页导入，不调用页面网关的 `/api/v1/text/news` 或 `/api/v1/text/novel`。

本地版和服务商版使用同一组工具。差别只在入口、鉴权和并发。

本次整合的改动与后续交接见 [整合改进说明](HANDOFF.md)。要求 Node.js >=20.18.1，推荐22。

## 本地版

适合当前机器上的 MCP 客户端。使用标准输入输出，不需要令牌。EGTE、DeepSeek 和网页导入默认各同时处理 1 个请求，队列里最多再等 1 个；再多的请求会返回繁忙。

源码启动：

```sh
cd mcp
npm ci
node src/stdio.mjs
```

配置放在 `mcp/.env`，字段见 `.env.example`。

首次先把 `.env.example` 复制为 `.env`，填写自己的服务配置。AI客户端直接运行上述Node入口；单独在终端运行时会等待标准输入，这是正常行为。stdio客户端使用 `node` 命令，避免npm启动提示文字进入协议输出。

在 `mcp` 目录构建并启动镜像：

```sh
docker build --target local -t aigcdetect-text-mcp:local .
docker run -i --rm --network host --env-file .env aigcdetect-text-mcp:local
```

`--network host` 让容器访问本机的 EGTE。镜像只包含这个目录。

## 服务商版

适合对外提供同一组工具。进程使用 HTTP，启动时必须设置 `MCP_AUTH_TOKEN`，调用方在 `Authorization: Bearer` 中携带。默认监听本机地址。

对外只加一层 nginx。它负责 TLS、请求体大小和把请求分到一个或多个进程。示例在 `deploy/nginx.conf`。鉴权和排队仍在 MCP 进程内，不再单独加队列服务。

访问 DeepSeek 和公开网页时可以设置 `HTTPS_PROXY`。本机或内网的 EGTE、静态解析和浏览器渲染默认不走这个代理。

EGTE、DeepSeek 和网页导入分成三个有界队列，并发和队列长度由环境变量设置。队列满时返回繁忙。每个进程只计算自己的额度。

源码启动：

```sh
cd mcp
npm ci
node src/http.mjs
```

配置见 `.env.provider.example`。

例如把模板复制为 `.env.provider`，填写 `MCP_AUTH_TOKEN` 和模型Key后，在Linux的 `mcp/` 目录运行：

```sh
MCP_ENV_FILE=./.env.provider node src/http.mjs
```

MCP地址默认为 `http://127.0.0.1:8080/mcp`；`MCP_PORT` 可改端口，访问时需带 `Authorization: Bearer <令牌>`。

在 `mcp` 目录构建并启动镜像：

```sh
docker build --target provider -t aigcdetect-text-mcp:provider .
docker run --rm -p 127.0.0.1:8080:8080 --env-file .env.provider aigcdetect-text-mcp:provider
```

## 工具

八个工具两边都有。调用方提交标题和正文即可，服务内部完成句级切分。AI 类得分是未校准得分，不是概率。

- `text_service_status`：查看 EGTE、文本模型，以及可选的静态解析和浏览器渲染是否可用。不返回密钥和地址。
- `news_import_article`：从公开新闻页提取标题和正文。不绕过登录、付费或验证码，也不自动开始检测。
- `news_detect_ai`：新闻句级 AI 检测。默认返回全文判断和 AI、疑似 AI 片段。
- `news_proofread`：新闻初审、复审、终审和一校、二校、三校。返回能对上原文的问题和修改建议。
- `novel_import_chapter`：从公开章节页提取作品名、章节标题和正文。一次一章。
- `novel_detect_ai`：一章或多章的句级 AI 检测。跨章信息只来自同一次提交的章节。结果按章带有内容哈希，改写时原样传回。
- `novel_detect_quality`：重复叙述和水稿。默认两项都做。只提交一章时不会表示已经做过跨章比较。
- `novel_suggest_rewrites`：按上一次 AI 检测中的 AI 或疑似 AI 片段给出替换建议。正文已变化时拒绝生成。只返回建议，不改原文，也不保存版本。

新闻正文上限 5 万字。小说单章上限 10 万字，一次最多 20 章，合计不超过 30 万字。

静态 HTML 解析和浏览器渲染仍是可选的外部服务，只在常规网页提取失败时使用。未启用时，导入按原有失败结果返回，不编造正文。

## 最新检测规则与测试

每个送检片段至少50个有效字符。不足时持续合并相邻较短上下文，等长优先前文，合并后仍不足则继续。字数只计清洗后的Unicode文字与数字，不计标点、符号、空白和emoji；跨段可合并，跨章不合并。整篇/整章依然不足50字时不调用算法，保留无法评分。原文位置与原始加权统计保持不变。

`detail: "compact"` 默认只返回概览及风险片段，保留片段的模型版本和阈值。`detail: "full"` 还返回全部片段、`inputCharacterCount` 和段落得分。改写必须原样传回前次检测返回的章节哈希；不支持省略哈希后用修改稿重新计算来绕过检查。

```sh
npm test
```

目前17项测试通过，包含真实stdio进程、HTTP MCP客户端握手与工具调用；模型与网页上游使用模拟服务。未测试真实EGTE/DeepSeek、Docker镜像与生产压力。
