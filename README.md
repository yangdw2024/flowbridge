# FlowBridge (`v0.1.0`)

零 Playwright、复用日常已登录 Chrome 的 **Google Flow 本地队列守护进程 + 4 工具极简 MCP + Web 预览面板 + Antigravity 插件**。

## 快速开始（Windows PowerShell）

### 1. 安装依赖与运行自检
```powershell
cd E:\YDW\Gemini_Project\006
pnpm install
pnpm verify
```

### 2. 启动本地守护进程
```powershell
pnpm daemon
# 开启防视频扣费安全锁（只允许 0 积分生图）：
pnpm daemon:no-spend
```
首次启动会在终端打印 `Extension token`（持久化在 `~/.flowbridge/config.json`）。

### 3. 加载 Chrome 扩展（免构建）
1. 打开 `chrome://extensions/` 并开启右上角 **开发者模式**
2. 点击 **加载已解压的扩展程序**，选择 `E:\YDW\Gemini_Project\006\packages\extension`
3. 点击 FlowBridge 扩展图标，粘贴终端打印的 `Extension token` → **保存并连接**
4. 保持一个已登录的 `https://flow.google.com` 标签页打开

### 4. 10 秒接口自校准
1. 打开 `http://127.0.0.1:18765` → **接口自校准** 标签页
2. 点击 **开启录制**，在 `flow.google.com` 手动点一次生成（建议先测 0 积分图片）
3. 回到面板填入测试 Prompt，点击捕获请求上的 **设为生图接口** / **设为生视频接口** / **设为轮询接口**

### 5. 接入 Antigravity / Gemini
```powershell
.\antigravity-plugin\install.ps1
# 或手动导出 MCP 配置片段：
pnpm cli mcp-config
```
