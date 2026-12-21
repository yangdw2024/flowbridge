# FlowBridge 技术规格说明书 (`SPEC.md`, `v0.2.0`)

## 1. 设计目标
1. **免 Playwright 轻量化**：通过 Chrome MV3 扩展直接复用本地已登录的日常 Chrome 会话、系统代理、Cookie 与 reCAPTCHA 上下文。
2. **高内聚 6 工具 MCP**：仅暴露 `flow_status`、`flow_generate`、`flow_batch`、`flow_job`、`flow_assets`、`flow_reconcile`。
3. **抗改版热更新 Adapter**：端点 URL、Payload 模板（含 `count`、`duration_sec`、`upscale_4k`、`seed`、`start_frame_base64`、`end_frame_base64`）与响应路径解耦，支持页面抓包一键模板化并热写入 `~/.flowbridge/adapter.json`。
4. **持久化异步队列与防误扣状态机**：基于 Node 内置 `node:sqlite`（WAL 模式，低版本降级原子 JSON），实现批次管理（`batches` 表）、断点续跑（`resume_batch_id`）、断点续轮询与进程重启防双扣。
5. **内置 FlowBridge Studio 审片工作台**：`http://127.0.0.1:18765` 提供 2×2 抽卡对比、Hero 选优、键盘快捷键、首尾帧串联、Batch 分镜批跑与 `FFmpeg concat.txt` 导出。

## 2. 任务状态机
合法状态：`queued | submitting | polling | downloading | done | failed | uncertain | cancelled`
- 扣积分提交期超时 / 断连 / Daemon 崩溃恢复：`submitting -> uncertain`（绝不自动重试，支持通过 `flow_reconcile` 批量核查）。
- 轮询中 Daemon 重启恢复：自动续轮询直到落盘。
- 扣积分批次任务未传 `confirm_spend: true`：自动返回 `dry_run: true, requires_confirmation: true` 与预估总积分。

## 3. 安全边界
- 监听地址固定 `127.0.0.1`，严格校验 `Host` 与同端口 `Origin`（仅 `/api/pairing/*` 允许 `chrome-extension://` Origin）。
- `/ws/extension` 强制校验 48 字符随机 `token`，非法连接直接返回 `401`。
- 短码配对采用三步握手机制（`request` → `approve` 不回传 token → 扩展凭一次性 `requestId + code` 调用 `claim` 领取并立即销毁）。
- 本地参考图路径强制校验 `.png/.jpg/.jpeg/.webp` 白名单并拦截敏感凭据目录。
- 运行期数据全部落在 `~/.flowbridge/`（或 `FLOWBRIDGE_HOME`）。
