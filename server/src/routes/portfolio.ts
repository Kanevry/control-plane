import { Router } from "express";
import { assertAuthenticated } from "./authz.js";
import { portfolioSessionsService } from "../services/portfolio-sessions.js";

/**
 * Cross-repo session board (Agentic Builders Control Plane fork feature).
 *
 * Surfaces every session-orchestrator lease across the portfolio — which repos
 * have a live wave running, on which host, and which leftover locks are stale.
 * Read-only and DB-free, so it works even before any company is configured.
 * Additive route kept in a new file to stay rebase-cheap against upstream.
 */
export function portfolioRoutes() {
  const router = Router();
  const sessions = portfolioSessionsService();

  router.get("/portfolio/sessions", async (req, res) => {
    assertAuthenticated(req);
    res.json(await sessions.snapshot());
  });

  return router;
}
