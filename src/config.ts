import path from "path";

export type Protocol = "UDP" | "DoH" | "DoT";

export interface ResolverConfig {
  name: string;
  address: string;
  /** DoH endpoint URL (required when using DoH protocol) */
  dohUrl?: string;
  /** DoT hostname for SNI/TLS verification (required when using DoT protocol) */
  dotHostname?: string;
}

export interface Config {
  resolvers: ResolverConfig[];
  protocols: Protocol[];
  rampSteps: number[];
  stepDurationSec: number;
  timeoutMs: number;
  domainsFile: string;
  dbPath: string;
  port: number;
}

function parseResolvers(env: string | undefined): ResolverConfig[] {
  const defaults: ResolverConfig[] = [
    {
      name: "Gateway DNS",
      address: "172.64.36.1",
      dohUrl: "https://kffqrgnbd1.cloudflare-gateway.com/dns-query",
      dotHostname: "kffqrgnbd1.cloudflare-gateway.com",
    },
    {
      name: "Cloudflare 1.1.1.1",
      address: "1.1.1.1",
      dohUrl: "https://cloudflare-dns.com/dns-query",
      dotHostname: "cloudflare-dns.com",
    },
    {
      name: "Google 8.8.8.8",
      address: "8.8.8.8",
      dohUrl: "https://dns.google/dns-query",
      dotHostname: "dns.google",
    },
  ];
  if (!env) return defaults;

  // Well-known resolver metadata for DoH/DoT
  const knownResolvers: Record<string, Partial<ResolverConfig>> = {
    "172.64.36.1": { name: "Gateway DNS", dohUrl: "https://kffqrgnbd1.cloudflare-gateway.com/dns-query", dotHostname: "kffqrgnbd1.cloudflare-gateway.com" },
    "1.1.1.1": { name: "Cloudflare 1.1.1.1", dohUrl: "https://cloudflare-dns.com/dns-query", dotHostname: "cloudflare-dns.com" },
    "1.0.0.1": { name: "Cloudflare 1.0.0.1", dohUrl: "https://cloudflare-dns.com/dns-query", dotHostname: "cloudflare-dns.com" },
    "8.8.8.8": { name: "Google 8.8.8.8", dohUrl: "https://dns.google/dns-query", dotHostname: "dns.google" },
    "8.8.4.4": { name: "Google 8.8.4.4", dohUrl: "https://dns.google/dns-query", dotHostname: "dns.google" },
    "9.9.9.9": { name: "Quad9", dohUrl: "https://dns.quad9.net/dns-query", dotHostname: "dns.quad9.net" },
  };

  return env.split(",").map((addr) => {
    const a = addr.trim();
    const known = knownResolvers[a];
    return {
      name: known?.name || a,
      address: a,
      dohUrl: known?.dohUrl,
      dotHostname: known?.dotHostname,
    };
  });
}

function parseProtocols(env: string | undefined): Protocol[] {
  const valid: Protocol[] = ["UDP", "DoH", "DoT"];
  if (!env) return ["UDP"];
  const parsed = env
    .split(",")
    .map((s) => s.trim() as Protocol)
    .filter((p) => valid.includes(p));
  return parsed.length > 0 ? parsed : ["UDP"];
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
    protocols: parseProtocols(process.env.PROTOCOLS),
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
