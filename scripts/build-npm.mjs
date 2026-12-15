import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const NPM_DIR = path.join(ROOT, "npm");
const DIST_DIR = path.join(NPM_DIR, "dist");

fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(DIST_DIR, { recursive: true });

const tsconfigBuildPath = path.join(DIST_DIR, "tsconfig.build.json");
const tsconfigBuild = {
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    lib: ["ES2022"],
    strict: true,
    esModuleInterop: true,
    skipLibCheck: true,
    resolveJsonModule: true,
    outDir: DIST_DIR.replace(/\\/g, "/"),
    rootDir: path.join(ROOT, "packages").replace(/\\/g, "/"),
    noEmit: false,
    declaration: false,
    sourceMap: false,
  },
  include: [
    path.join(ROOT, "packages/protocol/src/**/*.ts").replace(/\\/g, "/"),
    path.join(ROOT, "packages/daemon/src/**/*.ts").replace(/\\/g, "/"),
    path.join(ROOT, "packages/cli/src/**/*.ts").replace(/\\/g, "/"),
  ],
};

fs.writeFileSync(tsconfigBuildPath, JSON.stringify(tsconfigBuild, null, 2), "utf-8");

const tscBin = path.join(ROOT, "node_modules", "typescript", "bin", "tsc");
execFileSync(process.execPath, [tscBin, "-p", tsconfigBuildPath], {
  cwd: ROOT,
  stdio: "inherit",
});
fs.unlinkSync(tsconfigBuildPath);

function rewriteProtocolImports(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      rewriteProtocolImports(full);
    } else if (entry.name.endsWith(".js")) {
      const content = fs.readFileSync(full, "utf-8");
      if (content.includes("@flowbridge/protocol")) {
        const updated = content.replace(
          /from\s+["']@flowbridge\/protocol["']/g,
          'from "../../protocol/src/index.js"'
        );
        fs.writeFileSync(full, updated, "utf-8");
      }
    }
  }
}

rewriteProtocolImports(path.join(DIST_DIR, "daemon"));
rewriteProtocolImports(path.join(DIST_DIR, "cli"));

fs.cpSync(path.join(ROOT, "packages/daemon/public"), path.join(DIST_DIR, "daemon/public"), {
  recursive: true,
});
fs.cpSync(path.join(ROOT, "packages/extension"), path.join(NPM_DIR, "extension"), {
  recursive: true,
});
fs.cpSync(
  path.join(ROOT, "antigravity-plugin/agy-flowbridge"),
  path.join(NPM_DIR, "antigravity-plugin/agy-flowbridge"),
  { recursive: true }
);
fs.copyFileSync(path.join(ROOT, "README.md"), path.join(NPM_DIR, "README.md"));
fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(NPM_DIR, "LICENSE"));

console.log("[build-npm] Built @yangdw2024/flowbridge into npm/dist/");
