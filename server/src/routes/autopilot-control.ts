import { Router } from "express";
import { assertAuthenticated } from "./authz.js";
import {
  autopilotControlService,
  AutopilotServiceError,
} from "../services/autopilot-control.js";

/**
 * Autopilot fleet cockpit routes (Agentic Builders Control Plane fork feature).
 *
 * Surfaces a read-only snapshot of autopilot run history and live worktrees
 * across every portfolio repo. Additive route kept in a new file to stay
 * rebase-cheap against upstream paperclip.
 *
 * Mutations: POST start (spawn headless autopilot), stop (SIGINT, ps-verified),
 * and gc-worktrees (delegates to the canonical gc-stale-worktrees.mjs).
 */
export function autopilotControlRoutes() {
  const router = Router();
  const service = autopilotControlService();

  router.get("/portfolio/autopilot", async (req, res) => {
    assertAuthenticated(req);
    res.json(await service.snapshot());
  });

  // -------------------------------------------------------------------------
  // Mutations
  // -------------------------------------------------------------------------

  router.post("/portfolio/autopilot/start", async (req, res) => {
    assertAuthenticated(req);
    try {
      const { repo, maxSessions, maxHours, dryRun } = req.body as {
        repo: unknown;
        maxSessions?: unknown;
        maxHours?: unknown;
        dryRun?: unknown;
      };
      const result = await service.start({
        repo: repo as string,
        maxSessions: maxSessions as number | undefined,
        maxHours: maxHours as number | undefined,
        dryRun: dryRun as boolean | undefined,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof AutopilotServiceError) {
        res
          .status(err.statusCode)
          .json({ ok: false, message: err.message });
        return;
      }
      throw err;
    }
  });

  router.post("/portfolio/autopilot/stop", async (req, res) => {
    assertAuthenticated(req);
    try {
      const { pid } = req.body as { pid: unknown };
      const result = await service.stop(pid as number);
      res.json(result);
    } catch (err) {
      if (err instanceof AutopilotServiceError) {
        res
          .status(err.statusCode)
          .json({ ok: false, message: err.message });
        return;
      }
      throw err;
    }
  });

  router.post("/portfolio/autopilot/gc-worktrees", async (req, res) => {
    assertAuthenticated(req);
    try {
      // Strict boolean: only a real JSON `true` triggers destructive apply;
      // any other value (incl. the string "true"/"false") stays dry-run.
      const { apply } = (req.body as { apply?: unknown }) ?? {};
      const result = await service.gcWorktrees(apply === true);
      res.json(result);
    } catch (err) {
      if (err instanceof AutopilotServiceError) {
        res
          .status(err.statusCode)
          .json({ ok: false, message: err.message });
        return;
      }
      throw err;
    }
  });

  return router;
}
