# GPU 服务器 MCP 部署

初次部署：2026-11-25；HTTP插件与临时上传凭证更新：2026-11-30。适配器部署在 mxz 的独立目录，不修改已有模型服务，也不重新加载模型。

服务器目录：`/mnt/vos-6d37s2q0/users/mxz/projects/video-mcp/`

| 模块 | MCP 本机端口 | 已有模型 API | 当前公网端点 |
|---|---|---|---|
| 通用视频 | 18610 | 8600 | https://ahead-views-powers-sci.trycloudflare.com/mcp |
| 人物换脸 | 18611 | 8601 | https://pan-follow-ratio-epic.trycloudflare.com/mcp |

两端均使用 Streamable HTTP 和独立 Bearer token。令牌保存在服务器 `general.token`、`deepfake.token`，权限为600；带令牌的百炼配置 `bailian-general.json`、`bailian-deepfake.json` 同样为600，不进入Git。接口只监听回环地址，由 Cloudflare 临时隧道提供HTTPS入口。隧道重建后地址会变化，必须同步更新百炼配置与 `VIDEO_PUBLIC_HOSTS`。当前是测试接入，不是固定域名的长期部署。

## 工具

- `create_video_upload`：申请600秒有效、一次性POST上传凭证，返回上传地址与受限请求头。
- `get_detection_status`：检查对应模型后端就绪状态，不运行检测。
- `submit_video_detection`：提交本模块检测，参数为 `file_id`、`video_url` 或 `video_path`，三选一，返回 `job_id`。URL必须是公网HTTPS、443端口；每次跳转检查目标网络地址。服务器路径仅允许本目录 `uploads/` 内文件，限制100MiB。
- `get_detection_result`：查询任务状态；`include_details=true` 返回移除大图后的结构化结果。
- `get_detection_report`：获取已完成任务Markdown报告。

每模块串行推理，最多8个未完成任务，调用已有后端超时1800秒。结果持久化在 `jobs/<module>/<job_id>/`；服务重启前未完成任务返回interrupted，不自动重复检测。URL下载的视频在任务结束后删除，结果与本地上传文件仍保留，由使用者按需要清理。

## 外部模型费用

已有后端含外部视觉模型复核，可能发送采样画面并产生费用。适配器默认拒绝提交检测；仅在用户明确同意数据传输和费用后，调用方可设置 `allow_external_review=true`。2026-11-30每模块已运行一次公开样本模型检测，并完成百炼HTTP工具测试和发布。外部视觉解释返回402，详细结果见[HTTP插件文档](../../../docs/BAILIAN_VIDEO_HTTP_API.md)。

## 启动

SDK：Python3.11+，`mcp==1.30.0`。独立 `.venv` 不改动模型推理环境。

```sh
cd /mnt/vos-6d37s2q0/users/mxz/projects/video-mcp
VIDEO_MODULE=general VIDEO_MCP_PORT=18610 VIDEO_PUBLIC_HOSTS=ahead-views-powers-sci.trycloudflare.com \
 nohup .venv/bin/python server.py >> logs/general.log 2>&1 < /dev/null &
VIDEO_MODULE=deepfake VIDEO_MCP_PORT=18611 VIDEO_PUBLIC_HOSTS=pan-follow-ratio-epic.trycloudflare.com \
 nohup .venv/bin/python server.py >> logs/deepfake.log 2>&1 < /dev/null &
```

启动前确认端口未被当前服务占用，避免重复启动。服务以nohup运行，可跨SSH断开存活；未配置开机自启。

隧道命令（重启后必须记录新地址并更新配置）：

```sh
nohup bin/cloudflared tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:18610 >> logs/general-tunnel.log 2>&1 < /dev/null &
nohup bin/cloudflared tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:18611 >> logs/deepfake-tunnel.log 2>&1 < /dev/null &
```

本机与公网协议验证脚本分别为服务器 `verify.py` 和 `verify_public.py`，不输出令牌。

## HTTP自定义插件

同一服务提供`GET /v1/health`、`POST /v1/jobs`、`GET /v1/jobs/{job_id}`、`GET /v1/jobs/{job_id}/report`。提交返回200和任务ID，报告返回JSON中的`report`字符串。HTTP提交支持`request_id`幂等重试；相同ID与不同输入返回400。`POST /files`支持Bearer或临时Upload凭证。

`bash run.sh general` / `bash run.sh deepfake`会从私有百炼配置推导允许Host及`VIDEO_UPLOAD_BASE_URL`。MCP有5个工具；百炼自定义API插件分别发布4个检测工具。调用示例与测试记录见[HTTP插件文档](../../../docs/BAILIAN_VIDEO_HTTP_API.md)。
