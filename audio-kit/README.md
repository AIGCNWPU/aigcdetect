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

## 同门接入与阿里云百炼配置

代码位于独立分支 `fwl/audio-api-mcp`，核心功能都在 `audio-kit/`。拉取已有仓库时运行：

```bash
git fetch origin
git switch --track origin/fwl/audio-api-mcp
# 已有本地同名分支则直接 git switch fwl/audio-api-mcp
```

### 1. 先分清两套密钥

| 配置项 | 谁生成 / 从哪里获取 | 填在哪里 |
| --- | --- | --- |
| 包装服务 Key | 部署者自行生成随机字符串；使用已有服务时向部署者索取 | 服务端 `API_KEYS`；直连 API/MCP 的客户端 `AUDIO_API_KEY`；百炼注册配置的 `Authorization: Bearer ...` |
| 百炼 Key | 百炼控制台的 API Key 管理页面创建，使用有权访问对应 MCP 的账号/业务空间 | 外部客户端访问百炼生成的 Endpoint 时使用，通常命名 `DASHSCOPE_API_KEY` |

两者不能混用。`API_KEYS` 可以配置多个逗号分隔的 Key，客户端只使用其中一项。`AUDIO_API_KEY` 是客户端约定的变量名，不是第三种密钥。SSH 登录凭据也不是上述任何一种 Key。

独立部署时，在仓库根目录生成包装服务 Key：

```bash
mkdir -p audio-kit/.local
(umask 077; python3 -c 'import secrets; print(secrets.token_urlsafe(32))' > audio-kit/.local/test.key)
```

只在首次部署时生成；不要重复执行覆盖正在使用的 Key。已有服务的使用者不能自行生成一个新 Key 就直接调用，必须使用服务端认可的 Key。

真实 Key 不随代码分发：`audio-kit/.env`、`audio-kit/.local/` 和项目 `.codex/config.toml` 均被 Git 忽略。同门拉取后需要自己配置。仓库里的 `REPLACE_WITH_...`、`your-api-key` 都是占位符。轮换包装 Key 后同步更新百炼的 Header；轮换百炼 Key 后同步更新客户端。

### 2. 启动包装服务并提供公网入口

准备 Python 3.11+、uv，以及可以访问的模型推理接口。所有命令从仓库根目录执行。

若模型在远程服务器、包装服务在本机，先在一个终端建立 SSH 转发（替换尖括号参数）：

```bash
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
  -L 127.0.0.1:18800:127.0.0.1:8000 -p <SSH_PORT> <USER>@<SERVER_IP>
```

另一个终端启动包装服务：

```bash
API_KEYS="$(cat audio-kit/.local/test.key)" \
AUDIO_UPSTREAM_URL=http://127.0.0.1:18800 \
uv run --python 3.11 audio-kit/api/server.py
```

模型与包装服务在同一服务器时可直接填写 `http://127.0.0.1:8000`，无需 SSH 转发。运行 `curl http://127.0.0.1:8800/readyz`，应返回 `{"status":"ready"}`。`/healthz` 和 Docker healthy 只代表包装进程存活，不能代替就绪检查。

临时公网测试：安装 cloudflared 后在另一个终端运行：

```bash
cloudflared tunnel --url http://127.0.0.1:8800 --protocol http2
```

记录生成的 `https://xxx.trycloudflare.com`。停止并重新启动**包装服务**，增加实际域名白名单（不带 https:// 和路径）：

```bash
API_KEYS="$(cat audio-kit/.local/test.key)" \
AUDIO_UPSTREAM_URL=http://127.0.0.1:18800 \
MCP_ALLOWED_HOSTS='xxx.trycloudflare.com,127.0.0.1:*,localhost:*' \
uv run --python 3.11 audio-kit/api/server.py
```

从公网访问 `https://xxx.trycloudflare.com/readyz` 验证入口。此时 MCP 地址为 `/mcp`，API 地址为 `/v1/audio/detect`。

临时链路为：客户端 → 百炼 → Cloudflare → 本机包装服务 → SSH → 模型。电脑关机、休眠或断网都会影响可用性；隧道失效重建后域名可能变化，需更新白名单及百炼配置。长期使用应将包装服务与正式隧道放在持续运行的服务器并绑定固定域名。HTTP 注册到百炼不等于把本机代码托管到了百炼。

如果管理员用 Nginx 以 `/audio-kit/` 前缀反代，公网 MCP 路径才是 `/audio-kit/mcp`；不要把此前的服务器 IP 或临时域名当成永久地址。反代应转发 Authorization、保留正确 Host，且不能跳转到网页登录页。参见 [`nginx.example.conf`](nginx.example.conf)。

### 3. 在百炼创建自定义 MCP

进入 MCP 管理 → 自定义服务 → 创建 MCP 服务 → 使用脚本部署：

- 名称：`VERITAS音频鉴伪`。
- 描述：`输入公网音频直链，检测 AI 合成语音、声音克隆及局部伪造，返回最终检测结论和可用定位信息。`
- 安装方式：`MCP服务地址（http）`。
- 配置：使用 [`mcp/bailian.json`](mcp/bailian.json)，将 URL 和 Key 占位符替换为自己部署的值：

```json
{
  "mcpServers": {
    "veritas-audio": {
      "type": "streamableHttp",
      "url": "https://你的公网域名/mcp",
      "headers": {
        "Authorization": "Bearer 你的包装服务Key"
      }
    }
  }
}
```

Header 中保留 `Bearer` 后的一个空格。这里填包装服务 Key，**不是百炼 Key**。提交部署后，在“工具”页检查是否发现 `detect_audio_forgery`。

在工具测试的代码模式中填整个对象：

```json
{"audio_url":"https://你的公网存储地址/short.wav"}
```

若界面显示单独的 `audio_url` 文本框，只填网址，不额外加引号。URL 必须是公网可下载的文件直链，不能是本地路径、登录网页或存储桶控制台页面。先用 4–10 秒 WAV 测试，再测长音频。成功应返回实际结果及 requestId；仅看到工具列表还不算推理成功。

修改 URL 或 Header：先**停止当前部署 → 编辑 MCP 服务配置 → 重新部署**。运行中只能编辑名称和描述，不能直接修改连接配置。无需为每次地址变动新建服务；如果确实重新创建了服务，百炼生成的 Endpoint 也会改变，客户端需要同步更新。[官方创建与修改流程](https://docs.agent.bailian.aliyun.com/zh/mcp/custom-services)。

### 4. Codex 等客户端通过百炼调用

服务详情页 → “外部调用 / 使用 MCP SDK 调用” → 复制 **Streamable HTTP Endpoint**，形如：

```text
https://dashscope.aliyuncs.com/api/v1/mcps/mcp-你的服务ID/mcp
```

这里使用百炼生成的地址；它与上一步填入百炼的 Cloudflare 地址是两个不同入口。点击“查看 API Key”或进入百炼 API Key 管理获取相应凭据。

项目根目录创建 `.codex/config.toml`，保留已有其他配置，只新增或更新同名 MCP 段：

```toml
[mcp_servers.veritas_audio]
url = "https://dashscope.aliyuncs.com/api/v1/mcps/mcp-你的服务ID/mcp"
bearer_token_env_var = "DASHSCOPE_API_KEY"
startup_timeout_sec = 60
tool_timeout_sec = 180
```

让启动 Codex 的进程环境包含 `DASHSCOPE_API_KEY`。终端里 export 不会自动传给已经打开的桌面应用。桌面应用不方便设置环境变量时，可删除上面的 `bearer_token_env_var`，改用以下本地配置（二选一）：

```toml
[mcp_servers.veritas_audio.http_headers]
Authorization = "Bearer 你的百炼APIKey"
```

含密钥文件执行 `chmod 600 .codex/config.toml`，不要提交或公开分享。项目已提供 `.codex/.gitignore` 排除该文件。在信任的本项目中新开会话，并明确要求直接使用 `veritas_audio` 的 `detect_audio_forgery`，传入 `audio_url`；不要让代理用 shell/curl 代替原生工具调用。原生 MCP 调用记录应包含服务器名、工具名和返回结果。

其他客户端可参考 `mcp/` 下各自模板：通过百炼时，将地址替换为百炼 Endpoint，并使用百炼 Key；直接访问自建 `/mcp` 时则使用包装服务 Key。远程 MCP 不接受电脑本地路径，本地文件桥接另见 `mcp/stdio.py`。

### 5. 普通 API 与百炼 API 插件

Public API 可以直接用 Python/curl 调用，不要求注册百炼：

```bash
export AUDIO_API_KEY="$(cat audio-kit/.local/test.key)"
curl --fail-with-body --max-time 180 \
  -H "Authorization: Bearer $AUDIO_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"audio_url":"https://你的公网存储地址/short.wav"}' \
  https://你的公网域名/v1/audio/detect
```

若配置百炼“自定义插件”：插件 URL 填公网根地址；服务级鉴权选 Header / bearer，Token 填包装服务 Key 本身（不再加 Bearer）；空 Header 行可删除。工具设置如下：

| 项目 | 填写内容 |
| --- | --- |
| 路径 / 方法 / 提交方式 | `/v1/audio/detect` / POST / application/json |
| 输入 | `audio_url`，String，Body，必填 |
| 输出顶层 | `data` 为 Object；`requestId` 为 String |
| data 子字段 | verdict 为 String；pFake、durationSec 为 Number；spoofMethod、spoofMethodLabel 为 String；warnings 为 Array<String> |

`fakeRegion` 可能是字符串 `all` 或二维区间数组，不能准确映射到只支持单一类型的下拉框，插件可先不声明此字段。当前没有 `fakeRegionText` 字段。原始 API/MCP 仍会返回可用的定位信息。

百炼智能体文档写明自定义插件有 5 秒超时限制，尚未确认工具测试窗口是否完全相同；不要把它当成 Remote MCP 的统一超时限制。我们的检测常需几十秒，因此优先使用已验证的 Remote MCP，API 插件在本轮测试中尚未成功验收。[官方插件超时说明](https://help.aliyun.com/zh/model-studio/single-agent-application)。

### 实测状态与排查

2026-11-26 已完成 Codex 原生 MCP 经百炼调用，以及 MCP SDK 经百炼的三次实际检测（约 62、57、64 秒，均 `isError=false`）。这是历史验证，不保证临时域名现在仍在线。真实 Key、Endpoint 配置和本地日志均不随 Git 分发。

| 现象 | 检查事项 |
| --- | --- |
| 401 | 使用了哪一套 Key，是否有 Bearer 前缀和空格，Key 是否仍有效 |
| 百炼返回 MCP 服务不存在 / 404 | 是否删掉或重建服务，客户端是否仍指向旧 Endpoint |
| DNS resolution failed / Tunnel not found | 临时隧道是否失效；重建后更新白名单和百炼 URL |
| 421 / Host 拒绝 | `MCP_ALLOWED_HOSTS` 是否包含实际公网域名，修改后是否重启服务 |
| UNSAFE_URL | 音频链接是否含多余引号、指向私网或不是允许的 HTTP/HTTPS 地址 |
| 平台超时但后台成功 | 对照 requestId 和服务耗时；延长本地超时不等于延长平台等待时间 |
| 调用量仍为 0 | 核对服务 ID；本轮出现过实际调用成功但面板为 0，刷新周期和统计范围未获确认，不能据此认定没有调用 |

MP4 曾在直调上游时出现解码失败，视频能力还需上游负责人确认。发布代码不代表完成服务器常驻部署；生产入口、固定域名、持续运行和长音频平台超时仍需部署方验收。
