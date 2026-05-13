# cf-qps-dns-resolution

DNS benchmark tool that tests resolver throughput with progressive ramp-up, multi-resolver comparison, and a real-time stats dashboard.

Built to validate DNS resolver behavior under load — specifically to prove whether query failures (timeouts) originate from the resolver itself or from the network path (e.g. GCP Cloud NAT, conntrack limits, ephemeral port exhaustion).

## How it works

1. Sends DNS queries (UDP/53, `A` records) at increasing QPS rates in configurable ramp steps
2. Tests multiple resolvers in parallel for direct comparison
3. Records every query result (latency, status, answers) in a local SQLite database
4. Serves a web dashboard with charts and detailed stats

## Quick start

### Local (Node.js)

```bash
npm install
npm run build
npm start
```

### Local (dev mode with tsx)

```bash
npm install
npm run dev
```

### Docker

```bash
docker compose up --build
```

The dashboard is available at **http://localhost:3000** and auto-refreshes every 5 seconds while the benchmark is running.

## Configuration

All settings are configurable via environment variables:

| Variable | Default | Description |
|---|---|---|
| `RESOLVERS` | `172.64.36.1,1.1.1.1,8.8.8.8` | Comma-separated resolver IPs |
| `RAMP_STEPS` | `10,30,50,100,150,200` | QPS targets for each ramp step |
| `STEP_DURATION` | `30` | Duration of each step in seconds |
| `TIMEOUT_MS` | `5000` | Per-query timeout in milliseconds |
| `DOMAINS_FILE` | `data/domains.txt` | Path to the domain list file |
| `DB_PATH` | `data/benchmark.db` | SQLite database path |
| `PORT` | `3000` | Dashboard HTTP port |

### Examples

```bash
# Test only Gateway DNS and Cloudflare public, ramp to 300 QPS
RESOLVERS="172.64.36.1,1.1.1.1" RAMP_STEPS="10,50,100,200,300" STEP_DURATION=60 npm start

# Docker with custom config
RESOLVERS="172.64.36.1,1.1.1.1,8.8.8.8" RAMP_STEPS="10,30,50,100,150,200" STEP_DURATION=30 \
  docker compose up --build
```

## Default resolvers

| Name | Address | Purpose |
|---|---|---|
| Gateway DNS | `172.64.36.1` | Cloudflare Zero Trust / Gateway DNS resolver |
| Cloudflare | `1.1.1.1` | Cloudflare public DNS (baseline) |
| Google | `8.8.8.8` | Google public DNS (external baseline) |

Testing all three in parallel isolates whether failures are resolver-specific or network-path-related.

## Dashboard

The web UI (Chart.js) provides:

- **Success rate by QPS step** — one line per resolver, shows at which QPS degradation begins
- **Latency percentiles (P50/P95/P99)** — per resolver and per step
- **Error timeline** — scatter plot of all non-success queries over time
- **Detailed stats table** — total queries, success/timeout/NXDOMAIN/SERVFAIL counts, latency breakdown

## Server-only mode

To view results from previous runs without starting a new benchmark:

```bash
npm start server
# or
node dist/index.js server
```

## API endpoints

| Endpoint | Description |
|---|---|
| `GET /api/runs` | List all benchmark runs |
| `GET /api/stats/:runId` | Aggregated stats per step and resolver |
| `GET /api/queries/:runId?limit=500&offset=0` | Raw query results (paginated) |
| `GET /api/errors/:runId` | Error timeline (non-success queries only) |

## Custom domain list

The default `data/domains.txt` contains ~415 popular domains. To use your own list, create a text file with one domain per line (lines starting with `#` are ignored) and either:

- Replace `data/domains.txt`
- Set `DOMAINS_FILE=/path/to/your/domains.txt`

## Technical details

- DNS queries use Node.js native `dns.Resolver` (UDP/53) — same protocol as `dig`
- Query timeout enforced via `Promise.race` (mirrors `dig +time=5 +tries=1`)
- SQLite in WAL mode with batched inserts (no I/O bottleneck during high QPS)
- Queries are paced with sub-millisecond drift correction to maintain target QPS

## Stack

- Node.js 22 + TypeScript
- `dns.Resolver` (native, UDP/53)
- `better-sqlite3` (synchronous, fast)
- Express (API + static files)
- Chart.js (dashboard)
- Docker + Docker Compose
