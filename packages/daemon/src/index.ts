import { loadOrCreateConfig } from "./config.js";
import { startDaemonServer } from "./server.js";

function parseArgs() {
  const args = process.argv.slice(2);
  let port: number | undefined;
  let noSpend: boolean | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--port" && args[i + 1]) port = Number(args[++i]);
    if (args[i] === "--no-spend") noSpend = true;
  }
  return { port, noSpend };
}

async function main() {
  const config = loadOrCreateConfig(parseArgs());
  const handle = await startDaemonServer(config);
  console.log(`[flowbridge-daemon] Listening on ${handle.baseUrl}`);
  console.log(`[flowbridge-daemon] Storage backend : ${handle.store.backend}`);
  console.log(`[flowbridge-daemon] No-spend guard  : ${config.noSpend ? "ENABLED" : "disabled"}`);
  console.log(`[flowbridge-daemon] Extension token : ${config.token}`);
  console.log(`[flowbridge-daemon] Config & assets : ${config.homeDir}`);
}

main().catch((err) => {
  console.error("[flowbridge-daemon] Fatal:", err);
  process.exit(1);
});
