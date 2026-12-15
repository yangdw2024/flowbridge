# FlowBridge (`v0.1.0`)

[![CI](https://img.shields.io/github/actions/workflow/status/yangdw2024/flowbridge/ci.yml?branch=main&label=CI)](https://github.com/yangdw2024/flowbridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

零 Playwright、复用日常已登录 Chrome 的 **Google Flow 本地队列守护进程 + 4 工具极简 MCP + Web 预览面板 + Antigravity 插件**。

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
首次启动会在终端打印 `Extension token`（持久化在 `~/.flowbridge/config.json`）。

### 2. 加载 Chrome 扩展（免构建）
1. 打开 `chrome://extensions/` 并开启右上角 **开发者模式**
2. 点击 **加载已解压的扩展程序**，选择仓库内的 `packages/extension` 目录
3. 点击 FlowBridge 扩展图标，粘贴终端打印的 `Extension token` → **保存并连接**
4. 保持一个已登录的 `https://flow.google.com` 标签页打开

### 3. 10 秒接口自校准
1. 打开 `http://127.0.0.1:18765` → **接口自校准** 标签页
2. 点击 **开启录制**，在 `flow.google.com` 手动点一次生成（建议先测 0 积分图片）
3. 回到面板填入测试 Prompt，点击捕获请求上的 **设为生图接口** / **设为生视频接口** / **设为轮询接口**

### 4. 接入 Antigravity / Gemini
```powershell
.\antigravity-plugin\install.ps1
# 或手动导出 MCP 配置片段：
pnpm cli mcp-config
```

## 已知边界与安全说明
- **零 Playwright**：仅通过 Chrome MV3 扩展在已登录标签页内执行同源 `fetch` 与 `grecaptcha`，不启动无头浏览器。
- **本地安全锁**：HTTP/WS 服务仅绑定 `127.0.0.1` 并校检 `Host` 与 `Origin`；扩展 WebSocket 连接强制校验 `Extension token`；支持 `--no-spend` 硬拦截高消耗视频任务。
- **接口校准**：Google Flow 内部 API 随版本迭代可能变化，首次使用需通过 Web 面板完成一次 10 秒抓包校准。
