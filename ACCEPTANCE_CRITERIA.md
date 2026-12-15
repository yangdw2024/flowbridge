# FlowBridge 分阶段验收清单 (`ACCEPTANCE_CRITERIA.md`)

- **Batch 1（协议与守护进程）**：`pnpm typecheck` 退出码 `0`；`tests/protocol.test.ts`、`tests/store-and-queue.test.ts`、`tests/daemon-http-ws.test.ts` 全绿。
- **Batch 2（扩展桥接与卫生红线）**：`tests/hygiene.test.ts` 通过 `node --check` 语法检查、零 Playwright 检查、零占位符扫描。
- **Batch 3（MCP 与 Antigravity 插件）**：4 工具契约、`antigravity-plugin/agy-flowbridge` 合规性、`pnpm cli mcp-config` 输出有效 JSON。
- **Batch 4（真实浏览器实测）**：在日常 Chrome 加载 `packages/extension`，完成 `flow.google.com` 10 秒抓包校准，并在 Antigravity 中完成生图与图生视频联调。
