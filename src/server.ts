import express from "express";
import path from "path";
import { getRuns, getStepStats, getQueries, getErrorTimeline } from "./stats";
import type { Config } from "./config";

export function startServer(config: Config): void {
  const app = express();

  // Serve static dashboard
  app.use(express.static(path.join(__dirname, "..", "public")));

  // API: list runs
  app.get("/api/runs", (_req, res) => {
    try {
      res.json(getRuns());
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // API: stats for a run (aggregated by step + resolver)
  app.get("/api/stats/:runId", (req, res) => {
    try {
      const runId = parseInt(req.params.runId, 10);
      res.json(getStepStats(runId));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // API: raw queries for a run (paginated)
  app.get("/api/queries/:runId", (req, res) => {
    try {
      const runId = parseInt(req.params.runId, 10);
      const limit = parseInt((req.query.limit as string) || "500", 10);
      const offset = parseInt((req.query.offset as string) || "0", 10);
      res.json(getQueries(runId, limit, offset));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // API: error timeline for a run
  app.get("/api/errors/:runId", (req, res) => {
    try {
      const runId = parseInt(req.params.runId, 10);
      res.json(getErrorTimeline(runId));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.listen(config.port, () => {
    console.log(`Dashboard available at http://localhost:${config.port}`);
  });
}
