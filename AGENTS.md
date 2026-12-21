# FlowBridge Agent 协作规范与防偷懒红线 (`AGENTS.md`)

本文件约束所有参与 FlowBridge 开发的 AI Agent 与人类维护者。任何违反下列红线的改动均视为**验收不通过**，不得宣称完成。

---

## 1. 绝对红线 (Non-Negotiable Red Lines)

### 红线 1：严禁重型浏览器依赖与硬编码假数据 (Zero Playwright & Zero Mock Data)
1. **零 Playwright / Puppeteer**：严禁引入 `playwright`、`puppeteer` 或自带 Chromium 二进制。所有与 `flow.google.com` 的会话复用必须通过 `packages/extension`（Chrome MV3 扩展桥接日常已登录浏览器）完成。
2. **零硬编码假结果与机器路径**：Daemon、CLI、MCP、Web UI 严禁伪造生成结果、假进度、硬编码示例图/视频或静默吞掉接口错误，且仓库内严禁残留本机绝对路径。接口未校准时必须显式返回 `NEEDS_CALIBRATION` 并提示校准步骤。

### 红线 2：防误扣与凭据隔离铁律 (Anti-Overspend & Credential Isolation)
1. **扣费提交绝不自动重试**：任何消耗视频积分（`estimated_credits > 0`）的提交请求若发生超时（`RPC_TIMEOUT`）、扩展断连（`EXTENSION_DISCONNECTED`）或守护进程重启中断，**严禁自动重发**，必须转入 `uncertain` 状态等待对账（`flow_reconcile`）或人工确认。
2. **`--no-spend` 与预算确认闸门强拦截**：当启用 `noSpend` 锁或预估积分超过 `maxCreditsPerJob` 时，必须在入队前返回 `403`（`NO_SPEND_BLOCKED` / `CREDIT_LIMIT_EXCEEDED`）；扣费批次任务未显式传入 `confirm_spend: true` 时必须停在 `dry_run` 预算确认态。
3. **凭据零入库与文件白名单**：本地扩展鉴权 Token、Cookie、账号信息、个人 `adapter.json` 中的私人 Header 严禁写入仓库或提交到 Git；所有运行期配置与本地资产统一保存在用户目录 `~/.flowbridge/`（或 `FLOWBRIDGE_HOME`）；本地参考图严格校验图片扩展名白名单。

### 红线 3：严禁空按钮、死链与占位代码 (Zero Dead Controls & Placeholders)
1. 源码目录 `packages/` 与 `antigravity-plugin/` 中严禁残留未实现占位注释、`Coming Soon`、`() => {}` 空回调或未接线按钮。
2. MCP 工具数量严格收敛在 **6 个高内聚正交工具**（`flow_status`、`flow_generate`、`flow_batch`、`flow_job`、`flow_assets`、`flow_reconcile`），禁止为了细碎参数膨胀工具定义列表污染 Agent 上下文。

### 红线 4：强制自检门禁与如实汇报 (Mandatory Verification Gate)
在每次向用户汇报阶段完成前，**必须**亲自运行以下命令并确认退出码全为 `0`：
```powershell
pnpm typecheck
pnpm test
pnpm build:npm
```
汇报时必须严格区分：本地未提交 vs 已提交 vs 已完成真实 Google Flow 页面实测。
