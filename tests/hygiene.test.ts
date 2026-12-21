import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function walkFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe("AGENTS.md red-line hygiene gates", () => {
  it("validates all JSON files across packages and antigravity-plugin", () => {
    const jsonFiles = [
      path.join(REPO_ROOT, "package.json"),
      path.join(REPO_ROOT, "tsconfig.base.json"),
      path.join(REPO_ROOT, "tsconfig.json"),
      ...walkFiles(path.join(REPO_ROOT, "packages"), [".json"]),
      ...walkFiles(path.join(REPO_ROOT, "antigravity-plugin"), [".json"]),
    ];
    expect(jsonFiles.length).toBeGreaterThanOrEqual(8);
    for (const jf of jsonFiles) {
      expect(() => JSON.parse(fs.readFileSync(jf, "utf-8"))).not.toThrow();
    }
  });

  it("enforces zero Playwright or Puppeteer dependencies in all package.json manifests", () => {
    const pkgFiles = [
      path.join(REPO_ROOT, "package.json"),
      ...walkFiles(path.join(REPO_ROOT, "packages"), ["package.json"]),
    ];
    for (const pf of pkgFiles) {
      const pkg = JSON.parse(fs.readFileSync(pf, "utf-8")) as Record<string, Record<string, string> | undefined>;
      const depNames = [
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
        ...Object.keys(pkg.peerDependencies ?? {}),
        ...Object.keys(pkg.optionalDependencies ?? {}),
      ].map((k) => k.toLowerCase());
      expect(depNames.some((d) => d.includes("playwright") || d.includes("puppeteer"))).toBe(false);
    }
  });

  it("passes node --check on every Chrome MV3 extension JS file", () => {
    const extJsFiles = walkFiles(path.join(REPO_ROOT, "packages/extension"), [".js"]);
    expect(extJsFiles.length).toBeGreaterThanOrEqual(4);
    for (const f of extJsFiles) {
      expect(() => execFileSync(process.execPath, ["--check", f], { stdio: "pipe" })).not.toThrow();
    }
  });

  it("contains zero TODO/FIXME/Coming Soon/empty arrow placeholders in packages and plugin", () => {
    const sourceFiles = [
      ...walkFiles(path.join(REPO_ROOT, "packages"), [".ts", ".js", ".html"]),
      ...walkFiles(path.join(REPO_ROOT, "antigravity-plugin"), [".json", ".md", ".ps1"]),
    ];
    const forbidden = [/\bTODO\b/, /\bFIXME\b/, /Coming Soon/i, /\(\)\s*=>\s*\{\s*\}/];
    for (const sf of sourceFiles) {
      const text = fs.readFileSync(sf, "utf-8");
      for (const re of forbidden) {
        expect(text, `Forbidden pattern ${re} found in ${sf}`).not.toMatch(re);
      }
    }
  });

  it("registers exactly 6 orthogonal MCP tools in packages/cli/src/mcpServer.ts", () => {
    const mcpSrc = fs.readFileSync(path.join(REPO_ROOT, "packages/cli/src/mcpServer.ts"), "utf-8");
    const toolMatches = Array.from(mcpSrc.matchAll(/server\.tool\(\s*"([^"]+)"/g)).map((m) => m[1]);
    expect(toolMatches).toEqual([
      "flow_status",
      "flow_generate",
      "flow_batch",
      "flow_job",
      "flow_assets",
      "flow_reconcile",
    ]);
  });

  it("outputs valid Windows-safe JSON from CLI mcp-config command", () => {
    const tsxCli = path.join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
    const cliEntry = path.join(REPO_ROOT, "packages", "cli", "src", "index.ts");
    const stdout = execFileSync(process.execPath, [tsxCli, cliEntry, "mcp-config", "--no-spend"], {
      cwd: REPO_ROOT,
      encoding: "utf-8",
    });
    const parsed = JSON.parse(stdout);
    expect(parsed.mcpServers.flowbridge.command).toBe("node");
    expect(parsed.mcpServers.flowbridge.args).toContain("mcp");
    expect(parsed.mcpServers.flowbridge.args).toContain("--no-spend");
  });
});
