# FlowBridge 技术规格说明书 (`SPEC.md`)

## 1. 设计目标
1. **免 Playwright 轻量化**：通过 Chrome MV3 扩展直接复用本地已登录的日常 Chrome 会话、系统代理、Cookie 与 reCAPTCHA 上下文。
2. **极简 4 工具 MCP**：仅暴露 `flow_status`、`flow_generate`、`flow_job`、`flow_assets`。
3. **抗改版热更新 Adapter**：端点 URL、Payload 模板与响应路径解耦，支持页面抓包一键模板化并热写入 `~/.flowbridge/adapter.json`。
4. **持久化异步队列与防误扣状态机**：基于 Node 内置 `node:sqlite`（WAL 模式，低版本降级原子 JSON），实现断点续轮询与进程重启防双扣。
5. **内置本地 Web 预览与资产库**：`http://127.0.0.1:18765` 提供队列监控、图/视频瀑布流预览、复制本地路径与设为参考图。

## 2. 任务状态机
合法状态：`queued | submitting | polling | downloading | done | failed | uncertain | cancelled`
- 扣积分提交期超时 / 断连 / Daemon 崩溃恢复：`submitting -> uncertain`（绝不自动重试）。
- 轮询中 Daemon 重启恢复：自动续轮询直到落盘。

## 3. 安全边界
- 监听地址固定 `127.0.0.1`。
- `/ws/extension` 强制校验 48 字符随机 `token`，非法连接直接返回 `401`。
- 运行期数据全部落在 `~/.flowbridge/`（或 `FLOWBRIDGE_HOME`）。
