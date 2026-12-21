import fs from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const PORT = Number(process.env.FLOWBRIDGE_PORT || 18765);
export const DAEMON_BASE_URL = (process.env.FLOWBRIDGE_DAEMON_URL || `http://127.0.0.1:${PORT}`).replace(/\/+$/, "");

export async function isDaemonHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`${DAEMON_BASE_URL}/api/health`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function resolveTsxCli(): string | null {
  const candidate = path.join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  return fs.existsSync(candidate) ? candidate : null;
}

export async function ensureDaemonRunning(opts?: { noSpend?: boolean }): Promise<void> {
  if (await isDaemonHealthy()) return;

  const compiledDaemonEntry = path.resolve(__dirname, "../../daemon/src/index.js");
  if (fs.existsSync(compiledDaemonEntry)) {
    const args = [compiledDaemonEntry, "--port", String(PORT)];
    if (opts?.noSpend) args.push("--no-spend");
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } else {
    const daemonEntry = path.resolve(__dirname, "../../daemon/src/index.ts");
    const tsxCli = resolveTsxCli();

    if (tsxCli) {
      const args = [tsxCli, daemonEntry, "--port", String(PORT)];
      if (opts?.noSpend) args.push("--no-spend");
      const child = spawn(process.execPath, args, {
        cwd: REPO_ROOT,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();
    } else {
      const args = ["--import", "tsx", daemonEntry, "--port", String(PORT)];
      if (opts?.noSpend) args.push("--no-spend");
      const child = spawn(process.execPath, args, {
        cwd: REPO_ROOT,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();
    }
  }

  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 300));
    if (await isDaemonHealthy()) return;
  }
  throw new Error(
    `Failed to auto-start FlowBridge daemon on ${DAEMON_BASE_URL}. Try running 'pnpm daemon' manually to inspect logs.`
  );
}

export async function daemonFetch<T = any>(endpoint: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${DAEMON_BASE_URL}${endpoint}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers || {}),
    },
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    throw new Error(data?.error || `Daemon HTTP ${res.status}`);
  }
  return data as T;
}
