#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { DAEMON_BASE_URL, daemonFetch, ensureDaemonRunning } from "./daemonClient.js";
import { runMcpServer } from "./mcpServer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function printHelp() {
  console.log(`
FlowBridge CLI (v0.2.0)

Usage:
  flowbridge mcp [--no-spend]             Start 6-tool MCP Server (stdio) for Antigravity / Gemini
  flowbridge status                       Show daemon, Chrome extension, Flow tab & queue status
  flowbridge gen "<prompt>" [options]     Generate image or video via local daemon
      --mode image|video                  Default: image
      --model auto|imagen|veo-3.1-fast|veo-3.1-quality
      --ratio 16:9|9:16|1:1               Default: 16:9
      --ref <asset_id_or_path>            Reference image (repeatable)
      --dry-run                           Estimate credits without calling Flow
      --no-wait                           Return job_id immediately
  flowbridge daemon [--port <n>] [--no-spend]
                                          Run local daemon in foreground
  flowbridge ui                           Open local Web preview & calibration dashboard
  flowbridge --version                    Print CLI version
  flowbridge mcp-config [--no-spend]      Print ready-to-paste Antigravity mcp_config.json snippet
`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  const cmd = args[0];

  if (!cmd || cmd === "-h" || cmd === "--help") {
    printHelp();
    return;
  }

  if (cmd === "-v" || cmd === "--version" || cmd === "version") {
    console.log("0.2.0");
    return;
  }

  if (cmd === "daemon") {
    const passArgs = args.slice(1);
    const compiledDaemon = path.resolve(__dirname, "../../daemon/src/index.js");
    const childArgs = fs.existsSync(compiledDaemon)
      ? [compiledDaemon, ...passArgs]
      : [path.resolve(__dirname, "../../../node_modules/tsx/dist/cli.mjs"), path.resolve(__dirname, "../../daemon/src/index.ts"), ...passArgs];
    const child = spawn(process.execPath, childArgs, { stdio: "inherit" });
    await new Promise<void>((resolve) => {
      child.on("exit", (code) => {
        process.exitCode = code ?? 0;
        resolve();
      });
    });
    return;
  }

  if (cmd === "mcp") {
    const noSpend = args.includes("--no-spend");
    await runMcpServer({ noSpend });
    return;
  }

  if (cmd === "mcp-config") {
    const noSpend = args.includes("--no-spend");
    const currentFile = fileURLToPath(import.meta.url);
    const isCompiled = currentFile.endsWith(".js");
    let mcpArgs: string[];
    if (isCompiled) {
      mcpArgs = [currentFile.replace(/\\/g, "/"), "mcp"];
    } else {
      const repoRoot = path.resolve(__dirname, "../../..");
      const tsxCli = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs").replace(/\\/g, "/");
      const entry = path.resolve(__dirname, "index.ts").replace(/\\/g, "/");
      mcpArgs = [tsxCli, entry, "mcp"];
    }
    if (noSpend) mcpArgs.push("--no-spend");
    const snippet = {
      mcpServers: {
        flowbridge: {
          command: "node",
          args: mcpArgs,
          env: {
            FLOWBRIDGE_PORT: String(process.env.FLOWBRIDGE_PORT || 18765),
          },
        },
      },
    };
    console.log(JSON.stringify(snippet, null, 2));
    return;
  }

  if (cmd === "status") {
    await ensureDaemonRunning();
    const st = await daemonFetch("/api/status");
    console.log(JSON.stringify(st, null, 2));
    return;
  }

  if (cmd === "ui") {
    await ensureDaemonRunning();
    console.log(`Opening ${DAEMON_BASE_URL} ...`);
    const opener =
      process.platform === "win32"
        ? ["cmd", ["/c", "start", "", DAEMON_BASE_URL]]
        : process.platform === "darwin"
          ? ["open", [DAEMON_BASE_URL]]
          : ["xdg-open", [DAEMON_BASE_URL]];
    spawn(opener[0] as string, opener[1] as string[], { detached: true, stdio: "ignore" }).unref();
    return;
  }

  if (cmd === "gen") {
    const prompt = args[1];
    if (!prompt || prompt.startsWith("--")) {
      console.error("Error: missing prompt. Example: flowbridge gen \"A neon cyberpunk cat\" --mode image");
      process.exit(1);
    }
    let mode: "image" | "video" = "image";
    let model = "auto";
    let aspect_ratio = "16:9";
    const reference_images: string[] = [];
    let dry_run = false;
    let wait = true;

    for (let i = 2; i < args.length; i++) {
      const a = args[i];
      if (a === "--mode" && args[i + 1]) mode = args[++i] as "image" | "video";
      else if (a === "--model" && args[i + 1]) model = args[++i];
      else if (a === "--ratio" && args[i + 1]) aspect_ratio = args[++i];
      else if (a === "--ref" && args[i + 1]) reference_images.push(args[++i]);
      else if (a === "--dry-run") dry_run = true;
      else if (a === "--no-wait") wait = false;
    }

    await ensureDaemonRunning();
    const res = await daemonFetch("/api/generate", {
      method: "POST",
      body: JSON.stringify({
        mode,
        prompt,
        model,
        aspect_ratio,
        reference_images,
        dry_run,
        wait,
      }),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error(`[flowbridge] Error: ${err?.message || err}`);
  process.exit(1);
});
