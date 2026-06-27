import { Router } from "express";
import { assertAuthenticated } from "./authz.js";
import { codexUsageService } from "../services/codex-usage.js";

/**
 * Cross-repo Codex LLM usage / quota slice (Agentic Builders Control Plane fork feature).
 *
 * Aggregates token consumption from the local Codex CLI state DB, bucketed by
 * repo and by model+effort, over a configurable sliding window.
 * Read-only, DB-path injectable via CODEX_STATE_DB env var.
 * Additive route kept in a new file to stay rebase-cheap against upstream.
 */
export function codexUsageRoutes() {
  const router = Router();
  const service = codexUsageService();

  router.get("/portfolio/llm-usage", (req, res) => {
    assertAuthenticated(req);

    const rawDays = req.query.days;
    const parsedDays = rawDays !== undefined ? parseInt(String(rawDays), 10) : 7;
    const days = Number.isNaN(parsedDays) ? 7 : parsedDays;

    res.json(service.usage(days));
  });

  return router;
}
