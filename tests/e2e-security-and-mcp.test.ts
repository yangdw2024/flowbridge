import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { loadOrCreateConfig } from "../packages/daemon/src/config.js";
import { startDaemonServer, type DaemonHandle } from "../packages/daemon/src/server.js";

const handles: DaemonHandle[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (handles.length > 0) {
    const h = handles.pop();
    if (h) await h.close();
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d && fs.existsSync(d)) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch { /* Windows SQLite handle release */ } }
  }
});

function rawHttpRequest(opts: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: opts.port,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk.toString();
        });
        res.on("end", () => {
          resolve({ status: res.statusCode || 0, headers: res.headers, body: data });
        });
      }
    );
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

describe("L2 / L4 / L5 E2E QA: Security Red-Teaming, Chinese Sandbox Path, and Live MCP Stdio", () => {
  it("L2 + L5: handles Chinese+space sandbox homeDir, SQLite PRAGMA integrity_check, strict Host/Origin/Content-Type/CSP, and blocks arbitrary local file reads", async () => {
    const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), "flowbridge-qa-"));
    tempDirs.push(rootTmp);
    const homeDir = path.join(rootTmp, "测试 数据 (QA)");
    const config = loadOrCreateConfig({ homeDir, port: 0, noSpend: true });
    const daemon = await startDaemonServer(config);
    handles.push(daemon);

    const url = new URL(daemon.baseUrl);
    const port = Number(url.port);

    const dbPath = path.join(homeDir, "flowbridge.sqlite");
    expect(fs.existsSync(dbPath)).toBe(true);
    const require = createRequire(import.meta.url);
    const sqliteMod = require("node:sqlite") as {
      DatabaseSync: new (p: string) => { prepare: (s: string) => { get: () => Record<string, string> }; close: () => void };
    };
    const db = new sqliteMod.DatabaseSync(dbPath);
    const integrity = db.prepare("PRAGMA integrity_check").get();
    db.close();
    expect(Object.values(integrity)[0]).toBe("ok");

    const uiRes = await rawHttpRequest({ port, method: "GET", path: "/" });
    expect(uiRes.status).toBe(200);
    expect(uiRes.headers["x-frame-options"]).toBe("DENY");
    expect(uiRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(String(uiRes.headers["content-security-policy"] || "")).toContain("default-src 'self'");

    const badHost = await rawHttpRequest({
      port,
      method: "GET",
      path: "/api/status",
      headers: { host: "evil.attacker.example:18765" },
    });
    expect(badHost.status).toBe(403);

    const crossPortOrigin = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/settings",
      headers: {
        host: `127.0.0.1:${port}`,
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({ noSpend: false }),
    });
    expect(crossPortOrigin.status).toBe(403);

    const extBlocked = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/settings",
      headers: {
        host: `127.0.0.1:${port}`,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        "content-type": "application/json",
      },
      body: JSON.stringify({ noSpend: false }),
    });
    expect(extBlocked.status).toBe(403);

    const extPairingOk = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/pairing/request",
      headers: {
        host: `127.0.0.1:${port}`,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(extPairingOk.status).toBe(200);

    const badMime = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/settings",
      headers: {
        host: `127.0.0.1:${port}`,
        "content-type": "text/plain",
      },
      body: '{"noSpend": false}',
    });
    expect(badMime.status).toBe(415);

    const secretFile = path.join(rootTmp, "secret.txt");
    fs.writeFileSync(secretFile, "TOP_SECRET_TOKEN_DATA");
    const badRefRes = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/generate",
      headers: {
        host: `127.0.0.1:${port}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        mode: "image",
        prompt: "test ref guard",
        model: "nano-banana-3",
        aspect_ratio: "16:9",
        count: 1,
        reference_images: [secretFile],
      }),
    });
    expect(badRefRes.status).toBe(400);
    expect(JSON.parse(badRefRes.body).code).toBe("INVALID_REFERENCE_PATH");
  });

  it("L4: live MCP stdio JSON-RPC initialize, tools/list (exact 6 tools), tools/call(flow_status), and invalid tool error", async () => {
    const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), "flowbridge-mcp-"));
    tempDirs.push(rootTmp);
    const config = loadOrCreateConfig({ homeDir: rootTmp, port: 0, noSpend: true });
    const daemon = await startDaemonServer(config);
    handles.push(daemon);

    const cliBin = path.resolve(process.cwd(), "packages/cli/src/index.ts");
    const tsxCli = path.resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");
    const child = spawn(process.execPath, [tsxCli, cliBin, "mcp"], {
      env: {
        ...process.env,
        FLOWBRIDGE_HOME: rootTmp,
        FLOWBRIDGE_DAEMON_URL: daemon.baseUrl,
        FLOWBRIDGE_PORT: String(daemon.port),
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses = new Map<number, any>();
    let buffer = "";
    const waiters: Array<() => void> = [];

    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const msg = JSON.parse(trimmed);
          if (typeof msg.id === "number") {
            responses.set(msg.id, msg);
            while (waiters.length > 0) waiters.shift()?.();
          }
        } catch {
          // ignore non-json log lines
        }
      }
    });

    const sendRpc = (id: number, method: string, params: Record<string, unknown> = {}) => {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      return new Promise<any>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`MCP RPC timeout for ${method}`)), 8000);
        const check = () => {
          if (responses.has(id)) {
            clearTimeout(timeout);
            resolve(responses.get(id));
          } else {
            waiters.push(check);
          }
        };
        check();
      });
    };

    try {
      const initRes = await sendRpc(1, "initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "qa-harness", version: "1.0.0" },
      });
      expect(initRes.result.serverInfo.name).toBe("flowbridge");
      expect(initRes.result.serverInfo.version).toBe("0.2.0");

      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n");

      const listRes = await sendRpc(2, "tools/list", {});
      const toolNames = (listRes.result.tools as Array<{ name: string }>).map((t) => t.name);
      expect(toolNames).toEqual([
        "flow_status",
        "flow_generate",
        "flow_batch",
        "flow_job",
        "flow_assets",
        "flow_reconcile",
      ]);

      const statusRes = await sendRpc(3, "tools/call", { name: "flow_status", arguments: {} });
      expect(statusRes.result.isError).not.toBe(true);
      const statusPayload = JSON.parse(statusRes.result.content[0].text);
      expect(statusPayload.daemon?.version || statusPayload.version).toBe("0.2.0");
      expect(statusPayload.daemon.noSpend).toBe(true);

      const unknownRes = await sendRpc(4, "tools/call", { name: "flow_nonexistent_tool", arguments: {} });
      expect(unknownRes.error || unknownRes.result?.isError).toBeTruthy();
    } finally {
      child.stdin.end();
      const closed = new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.killed) return resolve();
        child.once("close", () => resolve());
        setTimeout(() => resolve(), 2000);
      });
      child.kill();
      await closed;
    }
  });
});
