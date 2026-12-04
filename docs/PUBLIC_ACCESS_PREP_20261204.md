# 文本 MCP/API 公网接入准备（2026-12-04）

用户要求：检查现有服务器的 Nginx、域名和权限，准备公网接入配置；EGTE 保持原位置，先不部署，不使用 Computer Use。

## 现场结论

| 项目 | 只读检查结果 |
| --- | --- |
| Nginx | 当前计算服务器 PATH 和常见安装位置无二进制；常见配置目录不存在，nginx 系统服务未安装 |
| HTTP/HTTPS 监听 | 计算服务器没有 80/443 监听，不能把现有网站当成本机 Nginx 直接修改 |
| 域名 | aigcdetect.online 的解析指向 Cloudflare；响应含 Cloudflare 标识 |
| 证书 | TLS 验证成功，SAN 包含主域名和通配子域名；本次观察的到期日为 2027-02-25。公网证书可用不代表已有新增子域名路由 |
| 主网站 | 公网版本接口 200，仍为 299de4415c6de4976b1e239584aed182a3f177a2 / 20261119T014215 |
| 拟新增路径 | `/text-service/api/v1/text/status` 目前返回 404，尚未接入 |
| 文本服务 | 现有进程监听 0.0.0.0:8080 和 127.0.0.1:8088；前者当前不是仅回环绑定，本次未改动 |
| EGTE / 导入服务 | 8012、8013、8014 保持原回环监听，不移动、不重启 |
| 隧道 | 存在当前账号指向 8080 的临时 cloudflared 进程；未发现该账号常见位置的固定域名配置。其他账号也有隧道，不把它们推断为主网站实际入口 |
| sudo | 交互凭据经加密标准输入执行 `sudo -l` 后明确拒绝；当前账号不能执行 sudo |
| 用户级 systemd | manager 为 running，Linger=no；常驻运行需管理员确认 |
| 域名管理 | 用户确认目前只有阿里云账号；Cloudflare 域名/隧道的管理者与授权尚需确认 |

本次只导出了配置/路由元数据，没有读取 TLS 私钥、隧道令牌、认证文件内容或用户资料。私有检查输出保存在本机忽略目录 `output/public-access-20261204/`，不提交。未把无法从当前账号查看的阿里云安全组、Cloudflare 控制台权限标为“已检查通过”。

## 配置草案

文件在 [公网接入审阅稿](../mcp/deploy/public-access/README.md)。

主域名路径方案：

```text
https://aigcdetect.online/text-service/{mcp,api/v1/text/...}
  → 管理员维护的固定 Cloudflare 域名路由
  → 同一计算服务器回环 Nginx 18080（去除 /text-service）
  → 原文本代理 8080 → 内部服务 8088 → 原 EGTE 8012 / 现有文本模型
```

子域名备选：复用现有域名的 `text-api.aigcdetect.online`，通过管理员维护的固定隧道直达 8080，MCP 为 `/mcp`，API 为 `/api/v1/text/...`；无需额外路径改写，不改变主站 DNS/网页接口。两种方案均未应用。

现有主站也使用 `/api/v1/text/...`，因此不直接覆盖它的接口路由。Cloudflare 路径匹配不会自动剥离前缀，路径方案需回环代理。[官方说明](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/configuration-file/)

当前临时隧道没有稳定地址或生产可用性保证，不能据此宣称固定域名接入完成。[Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

Cloudflare 当前默认代理读超时为 125 秒，短请求成功不代表六阶段审校、多章检测等长请求可用；本地 1800 秒超时不能覆盖边缘限制。发布前要按实际套餐与最慢任务验收，必要时另行设计异步任务。[连接限制](https://developers.cloudflare.com/fundamentals/reference/connection-limits/)

## 仍需管理员提供的条件

1. 明确现有 Cloudflare 区域/固定隧道的管理者，并确认允许新增路径或子域名。
2. 路径方案需要可用 Nginx；子域名方案可省略该组件。当前账号不能自行安装系统 Nginx。
3. 确认长期进程守护权限；不修改其他账号的隧道或主网站进程。
4. 确认阿里云安全组与现有域名备案/接入状态。本次没有云控制台授权，不做推测性修改。

不需要迁移 EGTE，不需要把 8012/8013/8014 对外开放。最终所有公网调用仍由服务自身 Bearer 鉴权；模型 Key 只留在私有环境配置中。[阿里云安全组原则](https://www.alibabacloud.com/help/en/ecs/user-guide/overview-44)

## 验证与状态

准备的是审阅模板，不是部署脚本。本次未安装 Nginx、未复制配置到服务器、未修改 DNS/安全组/隧道、未启用用户服务，未 reload 或重启任何服务。原网站公开版本未变化，EGTE 原位置与进程保留。

配置静态检查、Cloudflare 离线规则校验及路径匹配结果保存在本机检查目录；Nginx 二进制不存在，未运行 `nginx -t`。合并到管理员真实路由配置后的校验、完整 HTTPS/API/MCP/长任务验收与回滚演练，均属于后续获准部署时的工作。

本次具体结果：现有 cloudflared 2026.11.2 对两个方案的隔离配置均校验成功，9 个 URL 的匹配结果全部符合预期；原网站路径和相似前缀未命中新规则。仅从标准输入提供配置，加上用于离线验证的临时兜底规则，不读写真实隧道配置、不启动隧道。18080 当前未监听。Nginx 静态检查核对了回环绑定、前缀剥离、Bearer 转发和 11 个上游路由映射；该检查不替代 Nginx 实际语法/转发验收。项目结构与文档链接检查通过。

本次内部健康检查：带令牌的文本状态接口 200，无令牌 401；EGTE 健康接口 200、ready=true。未为本次配置准备发起模型生成。
