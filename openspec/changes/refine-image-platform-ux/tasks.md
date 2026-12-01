# Tasks

- [x] T1 常驻推理守护进程 inference_daemon.py（DDA+SEED 加载、/health /mirror /seed）
- [x] T2 local-runtime/general-service 优先调用常驻服务、不可达回退 spawn
- [x] T3 deploy/aigc-inference.service systemd unit + 正式服务器部署长挂起
- [x] T4 截图两前端 + DeepSeek flash 文案审查，意见落 design 附录
- [x] T5 2.3 前端：核验功能收敛 + 新增小票核验预选 + 材料类型默认自动
- [x] T6 2.3 结果页重构：智能复核放大置顶、通过项统计化、字段/阶段默认折叠、去重陈述
- [x] T7 2.1 前端同步简化；示例区移至 Benchmark 之上
- [x] T8 MCP 调研文档 mcp-integration.md
- [x] T9 MCP server（市场 API 同源映射 5 工具，stdio+HTTP）
- [x] T10 回归（node/pytest/check/build/openspec）+ 三端同步 + 正式服务器部署验收

- [x] T11 四类核验入口、智能选择、辅助文案删减及前后端目的兼容
- [x] T12 图层状态保持、逐文件删除/全部清空、智能核查证据三列及浏览器回归
- [x] T13 正式服务与DDA-H+核验、修复重复平台实例、同步正式GitHub工作分支及部署验收

本轮 T11–T13 验证记录：[2.3 界面与正式部署核查](../../../docs/image-workstream/documents-ux-acceptance-20261120.md)。

- [x] T14 修复干净检出时 fflate 浏览器资源缺失，验证源码/构建访问并同步双仓库 CI

T14 证据：[干净检出与双仓库 CI 验收](../../../docs/image-workstream/source-preview-fix-20261112.md#2026-11-20-干净检出与-ci-修复)。

- [x] T15 智能核验结论卡展示覆盖材料清单/信息不足项，单文件区空态指引跨文件结论，澄清“任务级一次复核”

T15 证据：[智能核验结论卡覆盖范围修复](../../../docs/image-workstream/ai-highlight-coverage-20261201.md)。

- [x] T16 界面对照修订：入口标题/上传入口/业务类型三项/核验模式改名去小字/隐藏原生“未选择文件”；核查结果 ✅/❗ 图例与绿/深红配色；核验内容卡片下缘对齐、空态右移；示例横版且去小字

T16 证据：`tests/image-documents-ui.test.mjs`（图例与分组状态）、`tests/image-documents-example.test.mjs`（示例横版与图例）、`scripts/image-validation/check-documents-ux.mjs`（入口文案、模式按钮、原生文件框、卡片下缘对齐的浏览器断言）。

- [x] T17 入口分组组件：口号横幅、面板标题栏、四个分组行（标签胶囊）；核验模式选项上下排列、文字两行；删除“真实材料核验案例”提示条

T17 证据：`scripts/image-validation/check-documents-ux.mjs`（分组行数量为 4、开始按钮直属表单主体、提示条数量为 0、模式按钮文案）；1440 / 1280 / 900 / 390 四种宽度无横向溢出。
