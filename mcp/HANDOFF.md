# 新闻与网文 MCP / API 整合说明（更新于2026-12-05）

2026-12-05 新增第九个工具 `novel_suggest_quality_rewrites`，沿用网页水稿优化逻辑。`novel_detect_quality` 现在附带每章哈希和可直接交给优化工具的证据片段；只需质量结果，不等待 AI 检测。原八工具与 REST 路径保持兼容。调用与共享服务接入说明见 [QUALITY_REWRITES.md](QUALITY_REWRITES.md)；以下保留此前同步记录。

本轮把提供的包放入根目录 `mcp/`，保留独立运行、同一组八个工具、stdio与带Bearer鉴权的HTTP `/mcp`入口。业务范围只有新闻和网文。

这版主要改进：

- **同步送检规则**：每个送检片段至少50个有效字符，仅统计文字和数字；不足时反复合并相邻较短片段，等长优先前文，可跨段、不跨章，整篇或整章仍不足时保留无法评分，原文位置不变。
- **补全结果**：风险片段保留位置、模型版本和阈值；全文、分章得分及构成保留，`full`可取全部片段和段落得分。六轮审校分别返回检查内容和发现的问题。
- **改写防串稿**：必须传回前次章节`contentHash`，缺失或正文变化即拒绝；只给建议，不覆盖原文或保存版本。
- **接口修正**：404、未授权、未就绪不算服务可用，未知异常不回显内部配置。

本次同步服务器新增的 REST API、内部服务与对外代理。八个工具现在分别有对应 REST 路径，并保留新闻/小说两个综合入口；HTTP/MCP 共用运行时及 EGTE、模型、导入三条有界队列。入口清单见 [README](README.md)。

接手重点：`src/mcp/tools.mjs`、`src/mcp/app.mjs` 和 `src/mcp/present.mjs` 维护工具、协议与结果；原路径保留兼容转出。`src/http.mjs` 为 REST 与 MCP 内部服务，`src/proxy.mjs` 限定对外路径，`src/start.mjs` 一起启动两者。`src/core/` 由仓库的 `npm run sync:mcp:core` 同步，14 个核心文件及第三方许可副本必须一致。

在 `mcp/` 安装依赖并填写配置后，本地入口为 `npm run start:stdio`；HTTP 双入口为 `npm start`，要求 `SERVICE_AUTH_TOKEN`（兼容 API/MCP 旧名称）。默认内部 8088、代理 8080。仅单独运行 `node src/http.mjs` 时监听内部端口。根目录 `npm run start:mcp:provider` 现在启动双入口；旧客户端仍访问 8080 的 `/mcp`。

验证：26 项 MCP/API 测试全部通过，包含真实 stdio/HTTP SDK、代理与队列、水稿删除建议、50 有效字门槛、哈希和异常脱敏；上游使用模拟服务。2026-12-03 只读核对服务器：HTTP MCP 握手和八工具清单成功，REST 状态入口及 EGTE/解析健康接口成功；文本模型 `/models` 鉴权探测返回 401，真实生成可用性尚未确认，旧服务状态中的 model.reachable=true 不可据此采信。本地已保留严格探测，未修改服务器配置或部署代码。压测、EGTE 容器编排及带有效鉴权的真实生成验收仍待完成。

水稿优化的 MIT 规则与许可继续保留，REST `source: "quality"` 可请求质量建议；MCP 通过新增的专用工具接入。网页的接受、定位、隐藏、恢复及版本由网页自身维护。
