import { loadConfig } from "./config";
import { initDb } from "./db";
import { runBenchmark } from "./runner";
import { startServer } from "./server";

async function main() {
  const config = loadConfig();

  console.log("Initializing database...");
  initDb(config);

  const mode = process.argv[2];

  if (mode === "server") {
    // Server-only mode: just serve the dashboard for existing data
    console.log("Starting in server-only mode (no benchmark)...");
    startServer(config);
    return;
  }

  // Default: run benchmark then start server
  console.log("Starting DNS benchmark...");
  const runId = await runBenchmark(config);

  console.log(`Benchmark complete (run #${runId}). Starting dashboard server...`);
  startServer(config);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
