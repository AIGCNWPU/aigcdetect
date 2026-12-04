# 公网接入审阅稿

状态：只准备配置，未安装软件、未应用路由、未启停或重载服务。2026-12-04 的检查结果见 [检查记录](../../../docs/PUBLIC_ACCESS_PREP_20261204.md)。

当前计算服务器无 Nginx，无 80/443 监听；现有域名经过 Cloudflare。当前账号不能使用 sudo。不要把上级目录的独立站点 `nginx.conf` 直接套到这台服务器，也不要替换现有网站的域名、隧道或网关配置。

## 两个可审阅方案

| 方案 | 对外入口 | 本机上游 | 前置条件 |
| --- | --- | --- | --- |
| 主域名路径 | `https://aigcdetect.online/text-service/mcp`、`/text-service/api/v1/text/...` | 新建回环 Nginx 18080 去除前缀，再到已有 8080 | Cloudflare 管理者合并路径规则；管理员提供可用 Nginx；先检查 18080 空闲 |
| 现有域名的子域名备选 | `https://text-api.aigcdetect.online/mcp`、`/api/v1/text/...` | 已有 8080 | Cloudflare 管理者创建对应的固定域名路由和 DNS；无需路径改写或新增 Nginx |

子域名属于现有域名，不需要另外注册域名。两种方案仅供选择，不同时应用；最终由负责人和现有域名管理者确认。仅有阿里云账号不足以修改当前 Cloudflare 区域的域名/隧道路由。

Cloudflare `path` 只负责匹配，不会剥离 `/text-service/`。因此路径方案必须经过本目录的回环代理，不能直接把带前缀请求发到 8080。[Cloudflare 路径转发说明](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/configuration-file/)

## 文件用途

- `cloudflared-path.ingress.fragment.yml`：只有一条新增 ingress 规则，插入管理员现有规则中，置于同域名通配规则之前。不得整份覆盖现有隧道配置。
- `nginx-loopback.conf.example`：仅回环监听 18080 的完整配置。未来启动时须使用单独的可写 prefix，供 pid 和临时文件使用；不接管 80/443。
- `cloudflared-subdomain.ingress.fragment.yml`：子域名备选规则，路径方案不使用此文件。
- `news-article-public-api.service.example`：用户级守护模板。`@SERVICE_DIR@` 和 `@NODE_BIN@` 必须替换成发布时确认的目录和解释器绝对路径；不包含安装或启用命令。

服务器私有 `.env` 保留现有 Key 和访问令牌，不随这些模板传输。用户服务在命令参数中只覆盖监听地址/端口，避免 `.env` 中的旧监听配置覆盖回环绑定；EGTE 地址不被模板覆盖。模型 Key 与调用方 Bearer 令牌分别管理。

## 管理员需要处理

1. 确认现有域名的实际 Cloudflare 管理者和生产隧道；不得根据计算机上的其他同学临时隧道推测主站入口。
2. 选择上述一种路由，在原配置副本中合并新增规则，保留主站原规则及末尾兜底规则。
3. 确认同一个命名空间内的 8080 上游可达。当前计算服务器回环地址不能被另一台 ECS 直接当作本机回环使用。
4. 审核已有 8080 全网卡监听是否需要收紧。计划只绑定回环，但本次未改动该进程或安全组。
5. 确认用户服务的常驻方案：当前用户 manager 可用，但 `Linger=no`，尚不能保证退出最后一次登录后继续运行；由管理员决定启用 linger 或改用其维护的系统服务。
6. 核对 Cloudflare 的长请求限制。当前官方默认 Proxy Read Timeout 为 125 秒；即使本机代理为 1800 秒，也不能突破云端较短限制。长任务须完成实际验收，必要时另做异步任务接口或由管理员评估可调整的套餐设置。[Cloudflare 连接限制](https://developers.cloudflare.com/fundamentals/reference/connection-limits/)

现有 Quick Tunnel 只用于测试。其地址随进程变化，不能作为本次固定域名发布的完成依据。[Quick Tunnels 说明](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

## 发布前验证和回滚要求

这些是后续发布的检查项目，本次不执行安装、启用、reload 或 DNS 修改。

- 固定将要运行的 Git 提交，核对服务器独立目录与仓库 `mcp/` 的版本差异；原私有配置受限备份。
- 在可用 Nginx 环境中执行配置语法校验，并验证前缀去除、Bearer 转发、8 MB 限制和真实 POST MCP 握手。
- 在管理员合并后的 Cloudflare 配置副本上执行 ingress validate/rule，检查新路径/子域名命中新增规则，原网站 URL 仍命中原规则。
- 无令牌访问新入口须返回 401；正确令牌下状态、工具列表、短文检测可用。保留新闻/小说原网页的会话鉴权接口。
- 验证最慢的审校/多章请求与超时处理；健康检查不能代替真实生成验收。
- 回滚只撤销新增 ingress/代理/用户服务，恢复原配置副本；不动 EGTE、模型、账号数据库、其他同学服务和主网站部署版本。

## 本次验证边界

执行了只读现场检查、配置文件静态检查、Cloudflare 规则离线校验和匹配检查；验证细节以检查记录为准。本机和计算服务器均无 Nginx 可执行程序，未运行 `nginx -t`，未宣称公网发布已经通过验收。
