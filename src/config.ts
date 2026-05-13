import path from "path";

export interface Config {
  resolvers: { name: string; address: string }[];
  rampSteps: number[];
  stepDurationSec: number;
  timeoutMs: number;
  domainsFile: string;
  dbPath: string;
  port: number;
}

function parseResolvers(
  env: string | undefined
): { name: string; address: string }[] {
  const defaults = [
    { name: "Gateway DNS", address: "172.64.36.1" },
    { name: "Cloudflare 1.1.1.1", address: "1.1.1.1" },
    { name: "Google 8.8.8.8", address: "8.8.8.8" },
  ];
  if (!env) return defaults;
  return env.split(",").map((addr) => ({
    name: addr.trim(),
    address: addr.trim(),
  }));
}

function parseRampSteps(env: string | undefined): number[] {
  const defaults = [10, 30, 50, 100, 150, 200];
  if (!env) return defaults;
  return env
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !isNaN(n) && n > 0);
}

export function loadConfig(): Config {
  return {
    resolvers: parseResolvers(process.env.RESOLVERS),
    rampSteps: parseRampSteps(process.env.RAMP_STEPS),
    stepDurationSec: parseInt(process.env.STEP_DURATION || "30", 10),
    timeoutMs: parseInt(process.env.TIMEOUT_MS || "5000", 10),
    domainsFile:
      process.env.DOMAINS_FILE ||
      path.join(__dirname, "..", "data", "domains.txt"),
    dbPath:
      process.env.DB_PATH ||
      path.join(__dirname, "..", "data", "benchmark.db"),
    port: parseInt(process.env.PORT || "3000", 10),
  };
}
