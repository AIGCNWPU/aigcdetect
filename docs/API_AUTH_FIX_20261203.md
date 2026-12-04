# 文本模型 401 鉴权修复（2026-12-03）

负责人要求使用本地 `api.txt` 的 API Key，优先解决服务器模型接口的 401。本次仅更新私有配置与重启新闻/小说服务，没有推送 Git 分支、部署代码或修改其他模块。

## 原因与修改

服务器新闻/小说服务配置中的模型 Key 与 `api.txt` 不一致。同一模型接口、同一服务器网络下，旧 Key 的 `/models` 请求返回 401，`api.txt` 的 Key 返回 200；使用新 Key 的最小 JSON 生成也返回 200 且结果有效。

服务器原配置已备份到该用户的私有状态目录，目录权限 700、备份文件权限 600。仅替换服务环境配置中的 `TEXT_MODEL_API_KEY` 并重启对应服务。本地忽略的 `.env` 也更新为相同 Key，核对其余设置未变化。没有把密钥、旧配置或模型生成正文写入 Git。

重启过程中原进程没有按预期退出，首轮检查失败；随后重新启动服务，最终以实际业务请求确认可用。最初恢复脚本对 `GET /mcp` 的返回码判定过窄，因此其恢复标志不能作为最终结果；以下真实 POST 业务检查为最终验收依据。

## 最终验收

| 检查 | 结果 |
| --- | --- |
| 本地使用 api.txt 请求模型列表 | HTTP 200，可获取模型列表 |
| 服务器使用新 Key 请求模型列表 | HTTP 200 |
| 服务器使用新 Key 最小 JSON 生成 | HTTP 200，返回有效 JSON |
| 重启后 REST `/api/v1/text/novel/quality` | HTTP 200，status=completed，返回 quality，incompleteServices=[]，约 7 秒 |
| 重启后 HTTP MCP `novel_detect_quality` | HTTP 200，status=completed，返回 quality，incompleteServices=[]，约 6 秒 |
| 私有配置排除 | api.txt、.env、私有备份及诊断脚本均未加入 Git |

此次验证使用合成短文，没有使用用户上传材料。未逐一重跑六阶段新闻审校和全部改写任务，不能把这些业务也表述为本次全部端到端验收通过。

## 单独的连接问题

Codex 当前 SSH/stdio MCP 工具调用仍报 `Transport closed`；一次独立 SSH/stdio SDK 连接也在协议握手前关闭。HTTP MCP 已完成真实检测，因此该现象与上述已修复的模型 401 分别记录。本次没有修改 Codex 的 MCP 配置或宣称 SSH/stdio 连接已经恢复。

后续连接排查：Windows OpenSSH 在过滤后的客户端环境中缺少 `ProgramData` 时退出 255；只补该变量后，独立 SDK 握手和八工具列表均成功。已备份并仅修改本机 Codex 的对应 MCP 环境配置；该私有配置不入 Git。界面操作被 Esc 停止，尚未完成 Codex 当前会话的重连验证，因此不把 SDK 成功表述为应用会话已恢复。

本机忽略目录 `output/api-auth-20261203/` 保存脱敏诊断与验收结果。`verification.json` 为最终 REST/HTTP MCP 业务验收，`diagnostic.json` 为新旧 Key 的对照结果；较早失败的重启检查保留供排查，不作为成功证据。
