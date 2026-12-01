# VERITAS Audio Kit — Public API & Remote MCP

VERITAS 音频鉴伪服务的对外封装层。单进程、单端口（默认 `8800`）同时提供 **Public HTTP API** 与 **Remote MCP（Streamable HTTP）**，零侵入对接内网已有模型服务（默认 `8000`）。

```text
HTTP Client (curl / SDK) ──▶ POST /v1/audio/detect ─┐
                                                    ├─▶ 鉴权 · 限频 · 流控 · 契约清洗 ─▶ 上游模型 (:8000)
AI Agent (Remote MCP)    ──▶ POST /mcp             ─┘
```

## 核心特性

- **双入口统一**：同一服务同时提供 REST API 与 Streamable HTTP MCP，外部客户端无需下载本仓库。
- **双模式输入**：API 支持 `multipart/form-data` 文件直传与 JSON `audio_url` 公网直链（支持 OSS/S3 预签名链接）。
- **统一安全边界**：共用 Bearer API Key 鉴权、按 Key 限频、Host/Origin 校验、SSRF 防护（防私网 IP 与 DNS rebinding）。
- **两级并发流控**：总在途上限保护内存，传输并发与 GPU 推理并发隔离，避免慢速上传/下载阻塞模型推理。
- **稳定对外契约**：白名单字段清洗，剥离内部调试字段与上游错误堆栈；异常定位区间优雅降级。
- **生产部署就绪**：内置 `/healthz` 与 `/readyz` 探针、脱敏审计日志、非 root 只读 Docker 镜像及 Nginx 反代模板。

---

## 快速开始

### 1. 直接运行（开发 / 服务器联调）

依赖声明在入口脚本顶部，推荐使用 [uv](https://docs.astral.sh/uv/) 启动（需要 Python 3.11+）：

```bash
# 本机启动
AUDIO_UPSTREAM_URL=http://127.0.0.1:8000 \
API_KEYS='your-api-key' \
uv run --python 3.11 audio-kit/api/server.py
```

服务器按 IP 联调时，需将客户端实际访问的 `IP:端口` 加入 `MCP_ALLOWED_HOSTS`：

```bash
AUDIO_UPSTREAM_URL=http://127.0.0.1:8000 \
AUDIO_HOST=0.0.0.0 \
AUDIO_PORT=8800 \
API_KEYS='your-api-key' \
MCP_ALLOWED_HOSTS='127.0.0.1:*,localhost:*,<SERVER_IP>:8800' \
uv run --python 3.11 audio-kit/api/server.py
```

### 2. Docker Compose 部署（推荐生产方式）

在 `audio-kit/` 目录下执行：

```bash
cp .env.example .env
# 编辑 .env：配置 AUDIO_UPSTREAM_URL、API_KEYS、MCP_ALLOWED_HOSTS、MCP_ALLOWED_ORIGINS
docker compose up -d --build
```

> **网络说明**：容器内的 `127.0.0.1` 指向容器自身而非宿主机。Compose 默认通过 `host.docker.internal:8000` 访问宿主机上游服务，要求上游监听容器可达地址；若上游仅监听宿主机回环，请改用原生进程启动或 `network_mode: host`。

### 3. HTTPS 反向代理

Compose 默认仅将 `8800` 绑定至宿主机回环（`127.0.0.1:8800`），公网流量建议通过 Nginx 或云网关接入 HTTPS。参考 [`nginx.example.conf`](nginx.example.conf) 配置域名与证书，关键要求：

- 透传 `Host` 与 `Authorization` 请求头；
- 关闭代理缓冲（`proxy_buffering off`、`proxy_request_buffering off`）；
- 请求体上限 ≥ `81m`，读写超时 ≥ `1020s`（或与自身超时配置对齐）。

### 4. 健康探针

| 端点 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /healthz` | 免鉴权 | 存活探针（Liveness），检查包装服务进程本身是否存活 |
| `GET /readyz` | 免鉴权 | 就绪探针（Readiness），探测上游 `/api/v1/health` 且确认 `modelLoaded=true`，未就绪返回 `503` |

> 容器 `healthy` 状态仅反映 `/healthz`；接入流量前请检查 `/readyz`。

---

## Public API 参考

### 接口定义

- **Endpoint**：`POST /v1/audio/detect`（兼容别名 `POST /api/v1/audio/forgery`）
- **鉴权**：`Authorization: Bearer <API_KEY>`（当 `API_KEYS` 非空时强制校验；`/docs` 与 `/openapi.json` 同样受鉴权保护）
- **模式**：同步返回最终结果，无任务 ID / 轮询
- **支持格式**：
  - 音频：`.wav` `.mp3` `.m4a` `.flac` `.ogg` `.opus`
  - 视频（由上游自动抽音轨）：`.mp4` `.mov` `.mkv` `.webm` `.avi` `.m4v` `.flv` `.ts`
- **限制**：单文件 ≤ **80 MiB**；时长上限（默认 120 秒）与实际解码由上游执行

### 调用示例

**方式一：文件直传（`multipart/form-data`）**

```bash
export AUDIO_API_KEY='your-api-key'

curl --fail-with-body --max-time 1020 \
  -H "Authorization: Bearer $AUDIO_API_KEY" \
  -F 'file=@recording.wav' \
  https://api.example.com/v1/audio/detect
```

**方式二：公网直链（`application/json`）**

```bash
curl --fail-with-body --max-time 1020 \
  -H "Authorization: Bearer $AUDIO_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"audio_url":"https://files.example.com/recording.wav?signature=..."}' \
  https://api.example.com/v1/audio/detect
```

**Python（`httpx`）**

```python
import os
import httpx

headers = {"Authorization": f"Bearer {os.environ['AUDIO_API_KEY']}"}

# 文件直传（如需传直链，将 files=... 替换为 json={"audio_url": "https://.../recording.wav"}）
with open("recording.wav", "rb") as audio:
    resp = httpx.post(
        "https://api.example.com/v1/audio/detect",
        headers=headers,
        files={"file": ("recording.wav", audio)},
        timeout=1020,
    )
resp.raise_for_status()
print(resp.json())
```

### `audio_url` 安全策略

- 仅允许公网 HTTP/HTTPS（80/443 端口），禁止私网/回环/链路本地/保留 IP、混合公私网 DNS 解析及 IPv4-mapped IPv6，并通过自定义 Resolver 复用已校验 IP 防止 DNS rebinding。
- 最多允许 **3 次重定向**，每一跳均重新校验目标 URL 与解析结果；下载请求不附带调用方 API Key、不继承系统代理、不接受压缩编码响应。
- 格式依次从最终 URL 路径后缀、`Content-Disposition`、`Content-Type` 推断；无后缀直链可正常识别，真实文件有效性由上游解码判定。
- DNS、重定向与流式下载共享 `AUDIO_DOWNLOAD_TIMEOUT_SECONDS` 总超时（默认 60 秒）。

### 响应契约

所有响应头均携带 `X-Request-ID`。

**单轨检测示例：**

```json
{
  "data": {
    "verdict": "fake",
    "mode": "single",
    "pFake": 0.91,
    "durationSec": 8.2,
    "spoofMethod": "speech synthesis",
    "spoofMethodLabel": "语音合成",
    "fakeRegion": [[2.0, 3.1]],
    "coverage": { "analyzed": 8.2, "total": 8.2 },
    "warnings": []
  },
  "requestId": "112a806b-d7bd-4815-8bae-8b9d098b176c"
}
```

**多说话人对话示例：**

```json
{
  "data": {
    "verdict": "A_fake",
    "mode": "dialogue",
    "durationSec": 34.46,
    "speakers": [
      {
        "id": "A",
        "isFake": true,
        "pFake": 0.99,
        "totalSpeech": 16.62,
        "segments": [[0.17, 3.25]],
        "fakeRegions": [[1.2, 2.8]]
      },
      {
        "id": "B",
        "isFake": false,
        "pFake": 0.01,
        "totalSpeech": 12.5,
        "segments": [[3.78, 6.51]],
        "fakeRegions": []
      }
    ],
    "warnings": []
  },
  "requestId": "..."
}
```

**字段与解读说明：**

- 必返字段：`data.verdict`、`data.warnings`、外层 `requestId`；其余字段仅在上游返回有效值时出现（分人模式下可能无顶层 `pFake`，请读取 `speakers[].pFake`）。
- 区间格式：`fakeRegion` 与 `speakers[].fakeRegions` 统一输出为 `[[start, end], ...]` 或 `"all"`；异常或无法解析的定位会省略并在 `warnings` 追加提示，不影响整体 `verdict`。
- 语义边界：`pFake` 为未校准模型分数，不等同于真实概率；`speakers[].segments` 是说话时间区间而非伪造区间；整体 `fake` 不代表未标注区间也存在伪造。
- 脱敏规则：不对外暴露上游 `raw`、`engine`、内部路径、调试 `windows` 及原始错误堆栈。

### 错误码

错误响应统一为 `{"error": {"code": "...", "message": "..."}, "requestId": "..."}`：

| HTTP 状态码 | 含义 |
| --- | --- |
| `400` | 输入非法、文件为空、URL 不安全或下载失败 |
| `401` | 缺少或无效的 Bearer API Key |
| `408` | 上传请求体超时 |
| `413` | 文件超过 80 MiB 或时长超过上游限制 |
| `415` | 不支持的 `Content-Type` 或媒体格式 |
| `422` | 上游无法解码媒体或无有效音轨 |
| `429` | 触发限频（`RATE_LIMITED`）、队列已满（`BUSY`）或排队超时（`WAIT_TIMEOUT`），附带 `Retry-After: 5` |
| `502` | 上游不可达或返回异常结果 |
| `504` | 上游推理超时（不会自动重试） |

---

## Remote MCP 接入

- **协议**：Streamable HTTP
- **Endpoint**：`https://api.example.com/mcp`
- **鉴权**：与 API 共用 `Authorization: Bearer <API_KEY>`
- **工具**：`detect_audio_forgery(audio_url: str)` — 接收公网音视频直链，返回中文摘要文本与 `structuredContent`（含原始清洗后的 `data`、`requestId`、`summary`、`interpretationNotes`）。

### 客户端配置模板

各客户端模板位于 `mcp/` 目录，使用前请替换示例域名与 `REPLACE_WITH_API_KEY`（勿将真实密钥提交至 Git）：

| 客户端 | 模板文件 | 目标配置路径 / 说明 |
| --- | --- | --- |
| **Codex** | [`mcp/codex.toml`](mcp/codex.toml) | `.codex/config.toml`（从环境变量 `AUDIO_API_KEY` 读取密钥） |
| **Claude Code** | [`mcp/claude-code.json`](mcp/claude-code.json) | `.mcp.json`（HTTP 类型） |
| **Cursor** | [`mcp/cursor.json`](mcp/cursor.json) | `.cursor/mcp.json` |
| **Antigravity** | [`mcp/antigravity.json`](mcp/antigravity.json) | `mcp_config.json`（`serverUrl`） |
| **Gemini CLI** | [`mcp/gemini-cli.json`](mcp/gemini-cli.json) | `.gemini/settings.json`（`httpUrl`） |
| **Pi** | [`mcp/pi.json`](mcp/pi.json) | `.pi/mcp.json`（从环境变量读取密钥） |
| **OpenCode V2** | [`mcp/opencode.json`](mcp/opencode.json) | `opencode.json` 的 `mcp.servers`（关闭 OAuth，使用静态 Key） |
| **Claude Desktop** | [`mcp/claude-desktop.json`](mcp/claude-desktop.json) | 本地桥接模式模板（见下方说明） |

> 本服务采用静态 Bearer Key 鉴权，暂未实现 OAuth 授权服务器；仅支持 OAuth 且不允许自定义 Header 的云平台需在前置网关层适配。

### 可选：本地文件桥接（stdio MCP）

如需在本地开发客户端中直接检测**本机文件路径**（而非公网 URL），可运行轻量桥接脚本：

```bash
AUDIO_API_URL=https://api.example.com \
AUDIO_API_KEY='your-api-key' \
uv run --python 3.11 audio-kit/mcp/stdio.py
```

该桥接暴露 `detect_audio_forgery(audio_path)`，读取本地音视频文件后上传至 `AUDIO_API_URL/v1/audio/detect`。

---

## 环境变量配置

完整模板见 [`.env.example`](.env.example)：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `AUDIO_UPSTREAM_URL` | `http://127.0.0.1:8000` | 上游音频检测服务根地址 |
| `API_KEYS` | 空 | 逗号分隔静态 Bearer Key；留空时免鉴权（**仅限隔离测试**） |
| `AUDIO_HOST` / `AUDIO_PORT` | `127.0.0.1` / `8800` | 监听地址与端口（容器内默认 `0.0.0.0:8800`） |
| `AUDIO_CONCURRENCY` | `1` | API 与 MCP 共享的最大推理并发数（单卡 GPU 建议为 1） |
| `AUDIO_TRANSFER_CONCURRENCY` | `4` | 上传/下载并发槽位数，不占用推理槽位 |
| `AUDIO_MAX_WAITING` | `4` | 最大等待数；总在途上限为 `AUDIO_CONCURRENCY + AUDIO_MAX_WAITING` |
| `AUDIO_WAIT_SECONDS` | `120` | 等待传输或推理槽位的单阶段超时（秒） |
| `AUDIO_DOWNLOAD_TIMEOUT_SECONDS` | `60` | `audio_url` 跳转与下载整链总超时（秒） |
| `AUDIO_TIMEOUT_SECONDS` | `600` | 上游模型推理超时（秒） |
| `AUDIO_REQUESTS_PER_MINUTE` | `60` | 每 Key 每分钟 HTTP 请求上限（`0` 表示关闭；免鉴权时共享额度） |
| `MCP_ALLOWED_HOSTS` | `127.0.0.1:*,localhost:*,test` | MCP Host 白名单（逗号分隔，生产需填写实际域名） |
| `MCP_ALLOWED_ORIGINS` | `http://localhost:*,http://127.0.0.1:*` | MCP 可信浏览器 Origin 白名单（逗号分隔） |

---

## 运维与架构说明

- **流控与内存边界**：请求在读取正文或下载直链前先申请总在途名额（超限即返回 `429 BUSY`），再依次通过传输槽位与推理槽位；单进程部署（`workers=1`）。多副本部署时请在网关层配置全局限流。
- **超时预算**：默认最坏路径耗时为 2 次等待槽位（各 120s）+ 上传/下载（60s）+ 推理（600s），因此示例客户端与 Nginx 模板统一预留 `1020s`。修改内部阶段超时后需同步调整网关与客户端超时。
- **审计日志**：日志以结构化 JSON 输出 `requestId`、`keyId`（Key 的 SHA-256 前 12 位）、固定路由、HTTP 状态码与耗时，不记录音频内容、URL、文件名或密钥。MCP 工具执行失败可能返回 HTTP `200` + `isError=true`，请以工具结果而非 HTTP 状态作为业务成功依据。
- **取消与重试**：客户端超时或断开不会取消上游正在进行的 GPU 计算；包装层与本地桥接均不自动重试。
- **视频抽音轨依赖**：视频格式（`.mp4` 等）的解封装与音轨抽取由上游服务执行，需确保上游运行环境具备 `ffmpeg` / `ffprobe`。

---

## 目录结构与测试

```text
audio-kit/
├── api/
│   ├── server.py            # 服务入口：Public API、健康探针、挂载 Remote MCP
│   ├── security.py          # Bearer 鉴权、限频、两级并发控制、审计日志
│   ├── upstream.py          # URL 安全下载（防 SSRF / 安全重定向）与上游推理调用
│   ├── schema.py            # 对外契约白名单与区间归一化
│   ├── example.py / .sh     # Python / curl 调用示例
│   └── test_*.py            # API 与安全边界回归测试
├── mcp/
│   ├── remote.py            # Streamable HTTP Remote MCP 工具定义
│   ├── presentation.py      # 中文摘要与结果解读约束
│   ├── stdio.py             # 可选本地文件桥接（server.py 为兼容入口）
│   ├── *.json / codex.toml  # 各 AI 客户端接入模板
│   └── test_mcp.py          # MCP 回归测试
├── Dockerfile               # 非 root Python 3.11 生产镜像
├── docker-compose.yml       # 容器编排配置（只读根文件系统）
├── nginx.example.conf       # HTTPS 反向代理参考配置
└── .env.example             # 环境变量模板
```

运行全部单元测试（无需启动真实 GPU 模型）：

```bash
python -m unittest discover -s audio-kit/api -p 'test_*.py' -v
python -m unittest discover -s audio-kit/mcp -p 'test_*.py' -v
```

---

## 阿里云百炼上线测试（2026-11-26）

### 接入方式与当前状态

使用百炼自定义 MCP 的“脚本部署 → 安装方式 `http`”，登记我们自己运行的 Remote MCP。此方式是注册现有端点，代码仍由我们的服务器运行；不需要把本目录发布到 PyPI，也不需要再次通过 AI 网关把 API 转成 MCP。[官方接入说明](https://help.aliyun.com/zh/model-studio/custom-mcp)、[已有 MCP 注册说明](https://help.aliyun.com/zh/model-studio/managed-agents-custom-mcp-skills)。

当前已有本地和服务器内网真实推理验证，但尚未完成百炼平台调用。2026-11-26 检查发现公网 `https://101.200.176.142/` 有可校验的 IP TLS 证书，当前跳转到“剧幕”登录页。`zqy` SSH 环境内未发现相应 Nginx 配置或 80/443 监听，因此不能把该环境的 localhost 当作公网 Nginx 所在主机。

**拟复用现有 HTTPS 入口增加 `/audio-kit/` 路由；以下地址是待配置的测试方案，目前不能直接当作已上线地址使用。**是否允许复用、反代实际可达的上游地址，需由入口管理员（如 yh）确认。原网站保持原路由。

| 用途 | 拟用公网地址 |
| --- | --- |
| Remote MCP | `https://101.200.176.142/audio-kit/mcp` |
| Public API | `https://101.200.176.142/audio-kit/v1/audio/detect` |
| 存活 / 就绪 | `https://101.200.176.142/audio-kit/healthz` / `readyz` |

### 交给入口管理员的配置要求

1. 将当前 `audio-kit/` 同步到持久目录，使用 Python 3.11+ 独立环境持续运行 `api/server.py`，连接实际模型地址。无需先 push GitHub。此前 `/tmp` 测试进程已停止，不能把它当作长期服务。Docker 不是本轮测试前提。
2. 设置非空 `API_KEYS`（建议百炼专用测试 Key），设置 `MCP_ALLOWED_HOSTS=101.200.176.142,101.200.176.142:443,127.0.0.1:*,localhost:*`。Host/Origin 列表会去除逗号两侧空白。Origin 只按实际可信来源配置，不应为了联调设成全部放行。
3. 在已有 HTTPS server 内增加下面的独立路径反代。`WRAPPER_INTERNAL_HOST` 必须替换为**从 Nginx 所在网络可达**的包装服务地址，不能未经确认填写 localhost。

```nginx
# 放入原 HTTPS server 内，不新增覆盖原网站的 location /。
location /audio-kit/ {
    # 尾部 / 必须保留：将 /audio-kit/mcp 转为包装层的 /mcp。
    proxy_pass http://WRAPPER_INTERNAL_HOST:8800/;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Authorization $http_authorization;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_request_buffering off;
    client_max_body_size 81m;
    client_body_timeout 60s;
    proxy_connect_timeout 5s;
    proxy_read_timeout 1020s;
    proxy_send_timeout 1020s;
    access_log off;
}
```

这条路径应直接进入包装层 Bearer 鉴权，不能被原网站的 Cookie 登录流程重定向到 `/internal-login`。若已有站点级登录拦截，需管理员为这条机器调用路径单独处理，不能关闭原网站整体登录保护。无需开放模型 8000 到公网。

### 先在公网检查，再注册百炼

在服务器外部运行（替换 Key；不要将真实 Key 写入 Git）：

```bash
export AUDIO_API_KEY='替换为包装层测试Key'
curl --fail-with-body https://101.200.176.142/audio-kit/readyz

# 只检查工具发现，不触发推理。
curl --fail-with-body \
  -H "Authorization: Bearer $AUDIO_API_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  https://101.200.176.142/audio-kit/mcp
```

预期 readyz 为 200 且 ready，工具列表包含 `detect_audio_forgery`。这是本服务 stateless 模式下的快速检查，完整握手由 MCP 客户端执行。若得到 302 或登录 HTML，说明仍进了网站登录路由；不要加 `curl -L` 掩盖它。不带 Key 调用 MCP 应为 401。

### 百炼控制台填写

进入 MCP 管理 → 自定义 → 创建 MCP 服务 → 使用脚本部署，安装方式选 `http`。名称可填“VERITAS 音频鉴伪测试”，描述可填“检测合成语音和声音克隆，输入音频公网直链，返回检测结论、模型分数和可疑区间”。粘贴 [`mcp/bailian.json`](mcp/bailian.json)，将 Key 占位符替换为服务器 `API_KEYS` 中的一项。

`type` 精确填写 `streamableHttp`，URL 使用 `/audio-kit/mcp`；不要填 `/sse`、API 检测路径或本机 localhost。Header 中是**我们包装层的 Key**，不是阿里云 `DASHSCOPE_API_KEY`。[官方 Header 配置示例](https://help.aliyun.com/zh/model-studio/managed-agents-custom-mcp-skills)、[HTTP 类型与请求头说明](https://help.aliyun.com/zh/model-studio/mcp-api/server/create)。

服务可用后，先在详情页“工具”中检查并调用 `detect_audio_forgery`，参数示例：

```json
{"audio_url":"https://你的OSS公网地址/short.wav?预签名参数"}
```

第一次用 4–10 秒的小 WAV/MP3，链接在测试期间保持有效；不要给电脑路径、OSS 控制台页面或登录后的下载页面。链接由我们的服务器下载，百炼传入 URL 并不意味着它会自动把聊天附件转成可用直链。

工具测试成功后，在百炼测试智能体中添加并启用该自定义 MCP，再用自然语言让它检测同一个链接。验收时确认有真实工具调用记录、`isError=false`、检测结论和中文摘要，不能仅凭模型口头说“已检测”判定成功。若用 Managed Agents API 挂载，应使用控制台分配的服务 ID，而不是显示名称，并启用相应工具。[Managed Agents 挂载规则](https://help.aliyun.com/zh/model-studio/managed-agents-custom-mcp-skills)。

### 本轮通过标准与限制

- **入口**：公网 TLS、就绪探针、Bearer 鉴权和 MCP 工具发现通过。
- **平台**：百炼工具页及测试智能体各完成一次真实短音频检测，保存 requestId、耗时与脱敏结果。
- **长音频**：再测 30/60 秒音频。此前 60 秒输入的服务器推理请求约 86 秒；我们的 1020 秒超时不等于百炼也等待这么久。本接入文档没有明确该入口统一的工具执行超时，须在实际平台核实，不能套用其他百炼产品的超时值。超时后先查服务日志，勿盲目重复触发 GPU 推理。[百炼超时排查](https://help.aliyun.com/zh/model-studio/mcp-faq)。
- **视频**：暂不作为首轮通过条件。此前 MP4 直调上游也返回 `NoBackendError`，须上游负责人确认解码能力后另测。
- **范围**：注册自定义服务用于当前账号及授权用户测试，不等于公开上架 MCP 市场或向所有百炼用户发布。[自定义服务访问范围](https://help.aliyun.com/zh/model-studio/mcp-faq)。

若公网入口无法复用，再由部署负责人提供独立测试入口；不必先迁移 GPU 模型或重写我们的包装层。


### 本地 Cloudflare 临时公网测试

已安装 cloudflared，可采用“百炼 → Cloudflare Quick Tunnel → 本机 API/MCP → SSH → 服务器模型”的临时链路。它不要求 Cloudflare 账号，不替代正式服务器部署。

本机测试运行文件集中在被 Git 忽略的 `.local/`：

- `public-url.txt`：当前公网根地址，MCP 路径为 `/mcp`，API 路径为 `/v1/audio/detect`。
- `bailian.json`：含当前地址与测试 Key 的完整百炼配置，权限为 600；仅粘贴到自己的百炼控制台，不提交 Git 或公开分享。
- `api.log`、`ssh.log`、`cloudflared.log`：三个进程的日志；对应 `.pid` 文件记录进程号。
- `public-api-result.json`、`public-mcp-result.json`：本轮公网实测结果。

使用时保持电脑联网、不休眠，三个进程均运行。Quick Tunnel 重启可能换地址，届时需更新 MCP_ALLOWED_HOSTS 以及百炼配置。不要给这个机器调用入口添加邮箱验证码或网页登录。临时隧道不支持 SSE；当前 MCP 采用 stateless + JSON 响应，需以实际平台联调结果为准。Cloudflare 与百炼的外层超时不会因本服务的 1020 秒设置而自动延长，先用短音频验证。


### 当前项目的 Codex 配置

本机 `.codex/config.toml` 已由本地 stdio 切换为百炼远程 Streamable HTTP，服务器名称仍为 `veritas_audio`。调用链为 Codex → 百炼 → Cloudflare → 本机包装服务 → SSH → 服务器模型。工具输入现在是 `audio_url` 公网直链，不再是本机 `audio_path`。

配置只对本项目生效，使用本地 `http_headers` 保存百炼鉴权，文件权限为 600，并由 `.codex/.gitignore` 排除提交。不要将此含凭据的文件作为公开模板。原 stdio 配置备份位于 `.local/codex-stdio.config.toml`。更换密钥时需同步更新项目配置。

项目配置的远程化不代表后端已迁出本机；Cloudflare、API 包装服务与 SSH 隧道仍需运行。新的 Codex 进程会读取项目配置；已有会话如仍显示 audio_path，请在此项目中新开会话后验证 audio_url 工具。原本地文件桥接仍保留在 mcp/stdio.py，仅当前项目接入改为远程。
