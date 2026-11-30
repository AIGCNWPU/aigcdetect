# 百炼视频检测自定义 API 插件

更新日期：2026-11-30。适用于3.1通用AI视频检测与3.2人物换脸检测。

## 1. 发布状态

两个插件均已在百炼默认业务空间创建。每个插件的4个检测工具均已启用，控制台显示“已发布”“调试状态：成功”。

| 模块 | 插件名称 | 控制台 |
|---|---|---|
| 3.1 通用视频 | `veritas-video-general-api` | [插件详情](https://bailian.console.aliyun.com/cn-beijing/flow-agent/component-manage/plugin/detail/1803730462136880_d8a8cfefcdd04b04a4274dcf1c255b43) |
| 3.2 人物换脸 | `veritas-video-deepfake-api` | [插件详情](https://bailian.console.aliyun.com/cn-beijing/flow-agent/component-manage/plugin/detail/1803730462136880_0a0e97d6667843168fa6682fc544740f) |

百炼保存工具定义与服务级Bearer鉴权，在智能体或工作流中调用服务器HTTP接口；模型推理仍由GPU服务器完成。此次发布为账号内自定义插件，不代表上架公共市场。

## 2. 在百炼调用

在智能体或工作流的工具选择器中添加对应自定义插件，启用所需工具。两个插件的工具名称相同，按模块选择插件。

调用顺序：上传视频取得`file_id` → 提交任务取得`job_id` → 查询任务 → 任务完成后获取报告。

| 工具 | HTTP接口 | 百炼输入 | 用途 |
|---|---|---|---|
| `get_detection_status` | `GET /v1/health` | `probe: "health"` | 查询模型就绪状态，不运行检测 |
| `submit_video_detection` | `POST /v1/jobs` | `file_id`、`allow_external_review`、`request_id` | 异步提交任务 |
| `get_detection_result` | `GET /v1/jobs/{job_id}` | `job_id` | 查询状态、风险和结构化证据 |
| `get_detection_report` | `GET /v1/jobs/{job_id}/report` | `job_id` | 返回JSON，其中`report`为Markdown字符串 |

`probe`用于满足百炼工具入参配置要求，后端忽略该参数。提交接口的三个参数均为JSON Body字段；查询、报告的`job_id`为Path参数。

提交示例：

```json
{
  "file_id": "上传接口实际返回的32位文件ID",
  "allow_external_review": true,
  "request_id": "调用端为本次请求生成的唯一标识"
}
```

`request_id`最长128字符。同一模块、同一请求重试必须复用该值及相同输入，服务器返回原任务而不重新推理；同一标识搭配不同输入会被拒绝。新检测使用新标识。此幂等能力目前属于HTTP提交接口，MCP提交工具未增加该参数。

HTTP提交成功返回200，仅表示任务已受理，不表示检测完成。首次受理通常返回`queued`，幂等重试可能直接返回`completed`。

```json
{"job_id":"实际任务ID","module":"general","status":"queued"}
```

状态包括`queued`、`running`、`completed`、`failed`、`interrupted`。以查询返回的状态判断完成；任务失败先检查`error`，不应自动反复提交。服务器重启不自动重跑未完成任务。

## 3. 调用端上传视频

上传由调用端发送文件字节，不需要把本机路径传给服务器。当前百炼已注册的4个检测工具使用上传后的`file_id`；二进制文件本体不作为LLM工具参数。

两个模块各有独立HTTPS入口：

```text
general:  https://ahead-views-powers-sci.trycloudflare.com
deepfake: https://pan-follow-ratio-epic.trycloudflare.com
```

### 3.1 通过MCP申请临时上传凭证

调用对应MCP服务的`create_video_upload`工具，不需要参数。返回上传地址、POST方法、请求头、600秒有效期及100MiB大小限制。调用端使用返回的请求头直接上传视频：

```python
import requests

# ticket是create_video_upload的实际结构化返回结果，请勿写入公开日志。
with open("test.mp4", "rb") as video:
    response = requests.post(
        ticket["upload_url"], headers=ticket["headers"], data=video, timeout=120
    )
response.raise_for_status()
file_id = response.json()["file_id"]
```

临时凭证只允许一次`POST /files`，不能查询结果或提交检测；任何一次上传尝试都会消耗凭证，失败后应重新申请。返回`201`及`file_id`后，将该ID传给百炼提交工具。凭证过期或复用返回401。服务重启使未使用临时凭证失效。

### 3.2 服务端应用使用Bearer上传

已有可信后端可从私有配置读取对应模块Bearer令牌，执行：

```sh
curl --fail-with-body -X POST "$VIDEO_BASE_URL/files" \
  -H "Authorization: Bearer $VIDEO_TOKEN" \
  -H "Content-Type: video/mp4" \
  --data-binary @test.mp4
```

`VIDEO_TOKEN`应来自受控环境变量，不应放进前端网页、提示词或Git。上传接口接受原始视频字节，不接受multipart或Base64 JSON；支持mp4、quicktime、webm及octet-stream类型，每个文件最多100MiB。上传文件和结果暂时保存在服务器，未配置自动到期清理。

HTTP后端仍支持公网`video_url`或受限服务器`video_path`，与`file_id`三选一；本次百炼插件提交工具注册的是`file_id`方式。服务器无法下载的公网视频可改用文件上传。

## 4. 本次验证结果

测试样本：SWAN-DF官方公开演示子集中的5秒换脸视频，文件SHA256：`d635295bdee13ed707f6fe8207c48120bc144530c7ea30a381f062c2789da6e4`。

| 模块 | 真实模型任务ID | 结果 | 覆盖情况 |
|---|---|---|---|
| 3.1 | `cace1c94ea0549519e9e344a7f71d538` | completed / medium | 2个采样窗口 |
| 3.2 | `d3f95c7d7cd34c0ebbf87b96759cc5ae` | completed / high | 1位人物、12张人脸采样画面 |

每模块实际运行一次模型检测；发布校验中的重复提交复用原任务。最初一次3.1 URL任务在下载阶段连接失败，未进入模型推理，之后改用已上传文件完成。

八个工具均通过百炼调试并发布。另验证：未鉴权返回401；缺少外部复核同意返回400；无效任务ID返回404；幂等标识与输入冲突返回400；这些负向检查未创建新任务。两模块MCP均发现5个工具，临时凭证上传返回201，复用返回401。

## 5. 当前限制

- 外部DeepSeek视觉解释服务返回`402 Payment Required`，因此本次自动解释请求失败；本地专用检测模型、结果查询与Markdown报告均已完成。需由账号持有人检查该供应商余额/计费状态后再验证解释能力，本次未充值，也未为此重复检测。
- 单条样本用于接口联调，不构成准确率评测；风险分数未做业务校准。
- 人脸输出主要是采样证据，摘要中仍可能出现`0.0–0.0秒`的单点区间，不应视为精确连续时间定位。
- 公网入口使用Cloudflare临时隧道，隧道重建可能换域名；须同步更新百炼插件URL、MCP配置及服务器允许的Host。服务未配置开机自启。
- 外部复核会发送采样画面并可能产生费用；仅在取得用户相应授权后设置`allow_external_review=true`。该参数为同意标志，不等于外部服务一定可用。
