# FlowBridge (`v0.2.0`)

[![CI](https://img.shields.io/github/actions/workflow/status/yangdw2024/flowbridge/ci.yml?branch=main&label=CI)](https://github.com/yangdw2024/flowbridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

零 Playwright、复用日常已登录 Chrome 的 **Google Flow 本地队列守护进程 + 6 工具高内聚 MCP + Cinema Studio 抽卡工作台 + Antigravity 插件**。

## 核心亮点 (`v0.2.0`)
- **原生 4 连抽卡与批量分镜**：支持 `count: 1–4` 并发变体、`flow_batch` 批量分镜引擎（含强制 Dry-Run 预算闸门与 `resume_batch_id` 断点续跑）、以及 `nano-banana-3` / `omni-1.2-flash` / `veo-3.1-lite` 模型与 `start_frame` / `end_frame` 首尾帧控制。
- **FlowBridge Studio 三栏暗黑审片台**：2×2 同步抽卡对比网格、键盘快捷键（`1-4` 设 Hero / `X` 淘汰 / `R` 重抽 / `Space` 同步播放 / `←/→` 切镜）、一键首尾帧串联与 `FFmpeg concat.txt` 导出。
- **6 工具极简 MCP 契约**：`flow_status`、`flow_generate`、`flow_batch`、`flow_job`、`flow_assets`、`flow_reconcile`，保持 Agent 上下文低负载。
- **三步短码安全配对**：扩展点击 **一键短码配对** → Studio 顶部横幅核对 6 位短码批准 → 扩展单次凭 `requestId + code` 领取 Token 并自动连接，无需手动翻找配置文件。

## 快速开始

### 方式 A：通过 npm 全局安装 CLI
```bash
npm install -g @yangdw2024/flowbridge
flowbridge status
flowbridge ui
```

### 方式 B：从源码运行（开发 / 本地插件模式）
```powershell
git clone https://github.com/yangdw2024/flowbridge.git
cd flowbridge
pnpm install
pnpm verify
```

### 1. 启动本地守护进程
```powershell
pnpm daemon
# 开启防视频扣费安全锁（只允许 0 积分生图）：
pnpm daemon:no-spend
```
首次启动会在终端打印 `Extension token`（持久化在 `~/.flowbridge/config.json`），也支持直接使用扩展一键短码配对。

### 2. 加载 Chrome 扩展（免构建）
1. 打开 `chrome://extensions/` 并开启右上角 **开发者模式**
2. 点击 **加载已解压的扩展程序**，选择仓库内的 `packages/extension` 目录
3. 点击 FlowBridge 扩展图标，点击 **一键短码配对**（在 Studio 面板批准）或粘贴 `Extension token` → **保存并连接**
4. 保持一个已登录的 `https://flow.google.com` 标签页打开

### 3. 10 秒接口自校准
1. 打开 `http://127.0.0.1:18765` → **接口自校准** 视图
2. 点击 **开启录制**，在 `flow.google.com` 手动点一次生成（建议先测 0 积分 `nano-banana-3` 图片）
3. 回到面板填入测试 Prompt，点击捕获请求上的 **设为生图接口** / **设为生视频接口** / **设为轮询接口**

### 4. 接入 Antigravity / Gemini
```powershell
.\antigravity-plugin\install.ps1
# 或手动导出 MCP 配置片段：
pnpm cli mcp-config
```

## 已知边界与安全说明
- **零 Playwright**：仅通过 Chrome MV3 扩展在已登录标签页内执行同源 `fetch` 与 `grecaptcha`，不启动无头浏览器。
- **本地安全基线**：HTTP/WS 服务仅绑定 `127.0.0.1` 并严格校验 `Host` 与同端口 `Origin`；非 JSON 写请求返回 `415`；HTML 响应附带 `CSP`、`X-Frame-Options: DENY` 与 `X-Content-Type-Options: nosniff`；本地参考图严格限制为 `.png/.jpg/.jpeg/.webp` 图片白名单并拦截敏感目录。
- **防误扣闸门**：`--no-spend` 硬拦截所有扣积分任务；批量扣费任务默认触发 `dry_run` 预算确认；扣费提交期断连或重启自动进入 `uncertain` 状态，需通过 `flow_reconcile` 核查，绝不盲目重试。
- **接口校准**：Google Flow 内部 API 随版本迭代可能变化，首次使用需通过 Studio 面板完成一次 10 秒抓包校准。
