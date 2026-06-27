import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AutopilotServiceError,
  KILL_SWITCH_CATALOG,
  autopilotControlService,
} from "./autopilot-control.js";

// ---------------------------------------------------------------------------
// Helper: write an autopilot.jsonl file with one or more JSON lines
// ---------------------------------------------------------------------------

async function writeJsonl(
  root: string,
  repo: string,
  lines: object[],
): Promise<void> {
  const dir = path.join(root, repo, ".orchestrator", "metrics");
  await mkdir(dir, { recursive: true });
  const content = lines.map((l) => JSON.stringify(l)).join("\n");
  await writeFile(path.join(dir, "autopilot.jsonl"), content, "utf8");
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("autopilotControlService", () => {
  // Temp dirs shared across tests in this file — cleaned up after each test.
  let portfolioRoot = "";
  let worktreeRoot = "";

  afterEach(async () => {
    if (portfolioRoot) {
      await rm(portfolioRoot, { recursive: true, force: true });
      portfolioRoot = "";
    }
    if (worktreeRoot) {
      await rm(worktreeRoot, { recursive: true, force: true });
      worktreeRoot = "";
    }
  });

  // -------------------------------------------------------------------------
  // A) snapshot() — JSONL parsing
  // -------------------------------------------------------------------------

  describe("snapshot() JSONL parsing", () => {
    it("reads the LAST line of autopilot.jsonl and maps all fields correctly", async () => {
      portfolioRoot = await mkdtemp(
        path.join(tmpdir(), "ap-ctrl-portfolio-"),
      );
      const nowMs = Date.parse("2026-06-27T12:00:00.000Z");

      await writeJsonl(portfolioRoot, "repoA", [
        // Older line — must be ignored
        {
          autopilot_run_id: "run-OLD",
          started_at: "2026-06-25T08:00:00.000Z",
          completed_at: "2026-06-25T09:00:00.000Z",
          kill_switch: "USER_ABORT",
          kill_switch_detail: "old detail",
          iterations_completed: 2,
          duration_seconds: 3600,
          total_tokens_used: 500,
        },
        // Newest line — service must return this one
        {
          autopilot_run_id: "run-NEW",
          started_at: "2026-06-27T10:00:00.000Z",
          completed_at: "2026-06-27T11:00:00.000Z",
          kill_switch: "STALL_TIMEOUT",
          kill_switch_detail: "no progress after 10 waves",
          iterations_completed: 5,
          duration_seconds: 3600,
          total_tokens_used: 1234,
        },
      ]);

      const snap = await autopilotControlService({
        portfolioRoot,
        worktreeRoot: "/nonexistent-wt-" + Date.now(),
        now: () => nowMs,
      }).snapshot();

      expect(snap.runs).toHaveLength(1);
      const run = snap.runs[0];
      expect(run.repo).toBe("repoA");
      expect(run.runId).toBe("run-NEW");
      expect(run.startedAt).toBe("2026-06-27T10:00:00.000Z");
      expect(run.completedAt).toBe("2026-06-27T11:00:00.000Z");
      expect(run.killSwitch).toBe("STALL_TIMEOUT");
      expect(run.killSwitchDetail).toBe("no progress after 10 waves");
      expect(run.iterationsCompleted).toBe(5);
      expect(run.durationSeconds).toBe(3600);
      expect(run.tokensUsed).toBe(1234);
      expect(run.status).toBe("completed");
    });

    it("derives status 'completed' when completed_at is present", async () => {
      portfolioRoot = await mkdtemp(
        path.join(tmpdir(), "ap-ctrl-portfolio-"),
      );
      const nowMs = Date.parse("2026-06-27T12:00:00.000Z");

      await writeJsonl(portfolioRoot, "repoCompleted", [
        {
          autopilot_run_id: "run-DONE",
          started_at: "2026-06-27T08:00:00.000Z",
          completed_at: "2026-06-27T10:00:00.000Z",
        },
      ]);

      const snap = await autopilotControlService({
        portfolioRoot,
        worktreeRoot: "/nonexistent-wt-" + Date.now(),
        now: () => nowMs,
      }).snapshot();

      const run = snap.runs.find((r) => r.repo === "repoCompleted");
      expect(run?.status).toBe("completed");
    });

    it("derives status 'running' when started_at is within 24h of now and completed_at is absent", async () => {
      portfolioRoot = await mkdtemp(
        path.join(tmpdir(), "ap-ctrl-portfolio-"),
      );
      const nowMs = Date.parse("2026-06-27T12:00:00.000Z");

      await writeJsonl(portfolioRoot, "repoRunning", [
        {
          autopilot_run_id: "run-LIVE",
          // 1 hour before now — within RUNNING_MAX_AGE_SECONDS (24h)
          started_at: "2026-06-27T11:00:00.000Z",
          completed_at: null,
        },
      ]);

      const snap = await autopilotControlService({
        portfolioRoot,
        worktreeRoot: "/nonexistent-wt-" + Date.now(),
        now: () => nowMs,
      }).snapshot();

      const run = snap.runs.find((r) => r.repo === "repoRunning");
      expect(run?.status).toBe("running");
    });

    it("derives status 'unknown' when started_at is older than 24h and completed_at is absent", async () => {
      portfolioRoot = await mkdtemp(
        path.join(tmpdir(), "ap-ctrl-portfolio-"),
      );
      const nowMs = Date.parse("2026-06-27T12:00:00.000Z");

      await writeJsonl(portfolioRoot, "repoUnknown", [
        {
          autopilot_run_id: "run-OLD",
          // 2 days + 2 hours before now — well beyond RUNNING_MAX_AGE_SECONDS
          started_at: "2026-06-25T10:00:00.000Z",
          completed_at: null,
        },
      ]);

      const snap = await autopilotControlService({
        portfolioRoot,
        worktreeRoot: "/nonexistent-wt-" + Date.now(),
        now: () => nowMs,
      }).snapshot();

      const run = snap.runs.find((r) => r.repo === "repoUnknown");
      expect(run?.status).toBe("unknown");
    });

    it("ignores a repo directory that has no autopilot.jsonl", async () => {
      portfolioRoot = await mkdtemp(
        path.join(tmpdir(), "ap-ctrl-portfolio-"),
      );
      // Create a repo dir WITHOUT the autopilot.jsonl file
      await mkdir(path.join(portfolioRoot, "repoNoFile"), { recursive: true });

      const snap = await autopilotControlService({
        portfolioRoot,
        worktreeRoot: "/nonexistent-wt-" + Date.now(),
        now: () => Date.parse("2026-06-27T12:00:00.000Z"),
      }).snapshot();

      expect(snap.runs).toHaveLength(0);
    });

    it("maps null-valued JSONL fields to null in AutopilotRun", async () => {
      portfolioRoot = await mkdtemp(
        path.join(tmpdir(), "ap-ctrl-portfolio-"),
      );
      const nowMs = Date.parse("2026-06-27T12:00:00.000Z");

      await writeJsonl(portfolioRoot, "repoNulls", [
        {
          autopilot_run_id: null,
          started_at: "2026-06-27T11:30:00.000Z",
          completed_at: null,
          kill_switch: null,
          kill_switch_detail: null,
          iterations_completed: null,
          duration_seconds: null,
          total_tokens_used: null,
        },
      ]);

      const snap = await autopilotControlService({
        portfolioRoot,
        worktreeRoot: "/nonexistent-wt-" + Date.now(),
        now: () => nowMs,
      }).snapshot();

      const run = snap.runs.find((r) => r.repo === "repoNulls");
      expect(run?.runId).toBeNull();
      expect(run?.killSwitch).toBeNull();
      expect(run?.iterationsCompleted).toBeNull();
      expect(run?.durationSeconds).toBeNull();
      expect(run?.tokensUsed).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // B) snapshot() — worktree staleness
  // -------------------------------------------------------------------------

  describe("snapshot() worktree staleness", () => {
    it("marks a worktree as stale when its mtime is 8 days before injected now", async () => {
      worktreeRoot = await mkdtemp(path.join(tmpdir(), "ap-ctrl-wt-"));
      const nowMs = Date.parse("2026-06-27T12:00:00.000Z");
      // 8 days ago in milliseconds
      const eightDaysAgoMs = nowMs - 8 * 24 * 3600 * 1000;

      const oldWtPath = path.join(worktreeRoot, "repoX", "42");
      await mkdir(oldWtPath, { recursive: true });
      // utimes takes atime/mtime as Unix epoch seconds (not milliseconds)
      await utimes(
        oldWtPath,
        eightDaysAgoMs / 1000,
        eightDaysAgoMs / 1000,
      );

      const snap = await autopilotControlService({
        portfolioRoot: "/nonexistent-portfolio-" + Date.now(),
        worktreeRoot,
        now: () => nowMs,
      }).snapshot();

      const wt = snap.worktrees.find(
        (w) => w.repo === "repoX" && w.issue === "42",
      );
      expect(wt?.stale).toBe(true);
      expect(wt?.ageSeconds).toBe(691200); // 8 * 24 * 3600
    });

    it("marks a worktree as NOT stale when its mtime is 1 hour before injected now", async () => {
      worktreeRoot = await mkdtemp(path.join(tmpdir(), "ap-ctrl-wt-"));
      const nowMs = Date.parse("2026-06-27T12:00:00.000Z");
      const oneHourAgoMs = nowMs - 1 * 3600 * 1000;

      const freshWtPath = path.join(worktreeRoot, "repoY", "99");
      await mkdir(freshWtPath, { recursive: true });
      await utimes(freshWtPath, oneHourAgoMs / 1000, oneHourAgoMs / 1000);

      const snap = await autopilotControlService({
        portfolioRoot: "/nonexistent-portfolio-" + Date.now(),
        worktreeRoot,
        now: () => nowMs,
      }).snapshot();

      const wt = snap.worktrees.find(
        (w) => w.repo === "repoY" && w.issue === "99",
      );
      expect(wt?.stale).toBe(false);
      expect(wt?.ageSeconds).toBe(3600);
    });

    it("computes ageSeconds from the injected clock, not wall time", async () => {
      worktreeRoot = await mkdtemp(path.join(tmpdir(), "ap-ctrl-wt-"));
      const nowMs = Date.parse("2026-06-27T12:00:00.000Z");
      const threeDaysAgoMs = nowMs - 3 * 24 * 3600 * 1000;

      const wtPath = path.join(worktreeRoot, "repoZ", "55");
      await mkdir(wtPath, { recursive: true });
      await utimes(wtPath, threeDaysAgoMs / 1000, threeDaysAgoMs / 1000);

      const snap = await autopilotControlService({
        portfolioRoot: "/nonexistent-portfolio-" + Date.now(),
        worktreeRoot,
        now: () => nowMs,
      }).snapshot();

      const wt = snap.worktrees.find((w) => w.issue === "55");
      expect(wt?.ageSeconds).toBe(259200); // 3 * 24 * 3600
      expect(wt?.stale).toBe(false);
    });

    it("returns empty worktrees when worktreeRoot does not exist", async () => {
      const snap = await autopilotControlService({
        portfolioRoot: "/nonexistent-portfolio-" + Date.now(),
        worktreeRoot: "/nonexistent-wt-dir-" + Date.now(),
        now: () => Date.parse("2026-06-27T12:00:00.000Z"),
      }).snapshot();

      expect(snap.worktrees).toEqual([]);
    });

    it("includes repo and issue fields matching the directory names", async () => {
      worktreeRoot = await mkdtemp(path.join(tmpdir(), "ap-ctrl-wt-"));
      const nowMs = Date.parse("2026-06-27T12:00:00.000Z");
      const oneHourAgoMs = nowMs - 3600 * 1000;

      const wtPath = path.join(worktreeRoot, "control-plane", "5");
      await mkdir(wtPath, { recursive: true });
      await utimes(wtPath, oneHourAgoMs / 1000, oneHourAgoMs / 1000);

      const snap = await autopilotControlService({
        portfolioRoot: "/nonexistent-portfolio-" + Date.now(),
        worktreeRoot,
        now: () => nowMs,
      }).snapshot();

      const wt = snap.worktrees.find(
        (w) => w.repo === "control-plane" && w.issue === "5",
      );
      expect(wt).toBeDefined();
      expect(wt?.path).toBe(wtPath);
    });
  });

  // -------------------------------------------------------------------------
  // C) killSwitchCatalog
  // -------------------------------------------------------------------------

  describe("snapshot() killSwitchCatalog", () => {
    it("snapshot includes known kill-switch identifiers in the catalog", async () => {
      const snap = await autopilotControlService({
        portfolioRoot: "/nonexistent-portfolio-" + Date.now(),
        worktreeRoot: "/nonexistent-wt-" + Date.now(),
        now: () => Date.parse("2026-06-27T12:00:00.000Z"),
      }).snapshot();

      expect(snap.killSwitchCatalog).toContain("SPIRAL");
      expect(snap.killSwitchCatalog).toContain("STALL_TIMEOUT");
      expect(snap.killSwitchCatalog).toContain("FAILED_WAVE");
    });

    it("exported KILL_SWITCH_CATALOG constant includes all known identifiers", () => {
      expect(KILL_SWITCH_CATALOG).toContain("SPIRAL");
      expect(KILL_SWITCH_CATALOG).toContain("STALL_TIMEOUT");
      expect(KILL_SWITCH_CATALOG).toContain("FAILED_WAVE");
      expect(KILL_SWITCH_CATALOG).toContain("USER_ABORT");
      expect(KILL_SWITCH_CATALOG).toContain("TOKEN_BUDGET_EXCEEDED");
      expect(KILL_SWITCH_CATALOG).toContain("MAX_SESSIONS_REACHED");
    });
  });

  // -------------------------------------------------------------------------
  // D) Mutation input validation
  // -------------------------------------------------------------------------

  describe("start() repo validation", () => {
    it.each([
      ["traversal path with slash", "../etc"],
      ["nested path with slash", "a/b"],
      ["absolute path", "/abs/path"],
      ["double dot", ".."],
    ])(
      "throws AutopilotServiceError for invalid repo: %s",
      async (_label, repo) => {
        const svc = autopilotControlService({
          portfolioRoot: "/nonexistent-" + Date.now(),
          worktreeRoot: "/nonexistent-" + Date.now(),
        });
        await expect(svc.start({ repo })).rejects.toThrow(
          AutopilotServiceError,
        );
      },
    );

    it("thrown error has statusCode 400 for path traversal", async () => {
      const svc = autopilotControlService({
        portfolioRoot: "/nonexistent-" + Date.now(),
        worktreeRoot: "/nonexistent-" + Date.now(),
      });
      const err = await svc
        .start({ repo: "../etc" })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AutopilotServiceError);
      expect((err as AutopilotServiceError).statusCode).toBe(400);
    });

    it("thrown error has statusCode 400 for slash-separated repo", async () => {
      const svc = autopilotControlService({
        portfolioRoot: "/nonexistent-" + Date.now(),
        worktreeRoot: "/nonexistent-" + Date.now(),
      });
      const err = await svc
        .start({ repo: "a/b" })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AutopilotServiceError);
      expect((err as AutopilotServiceError).statusCode).toBe(400);
    });

    it("thrown error has statusCode 400 for absolute path repo", async () => {
      const svc = autopilotControlService({
        portfolioRoot: "/nonexistent-" + Date.now(),
        worktreeRoot: "/nonexistent-" + Date.now(),
      });
      const err = await svc
        .start({ repo: "/abs/path" })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AutopilotServiceError);
      expect((err as AutopilotServiceError).statusCode).toBe(400);
    });
  });

  describe("stop() pid validation", () => {
    it.each([
      ["negative pid", -1],
      ["zero pid", 0],
      ["NaN pid", NaN],
    ])(
      "throws AutopilotServiceError for invalid pid: %s",
      async (_label, pid) => {
        const svc = autopilotControlService({
          portfolioRoot: "/nonexistent-" + Date.now(),
          worktreeRoot: "/nonexistent-" + Date.now(),
        });
        await expect(svc.stop(pid)).rejects.toThrow(AutopilotServiceError);
      },
    );

    it("thrown error has statusCode 400 for negative pid", async () => {
      const svc = autopilotControlService({
        portfolioRoot: "/nonexistent-" + Date.now(),
        worktreeRoot: "/nonexistent-" + Date.now(),
      });
      const err = await svc.stop(-1).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AutopilotServiceError);
      expect((err as AutopilotServiceError).statusCode).toBe(400);
    });

    it("thrown error has statusCode 400 for zero pid", async () => {
      const svc = autopilotControlService({
        portfolioRoot: "/nonexistent-" + Date.now(),
        worktreeRoot: "/nonexistent-" + Date.now(),
      });
      const err = await svc.stop(0).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AutopilotServiceError);
      expect((err as AutopilotServiceError).statusCode).toBe(400);
    });

    it("thrown error has statusCode 400 for NaN pid", async () => {
      const svc = autopilotControlService({
        portfolioRoot: "/nonexistent-" + Date.now(),
        worktreeRoot: "/nonexistent-" + Date.now(),
      });
      const err = await svc.stop(NaN).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AutopilotServiceError);
      expect((err as AutopilotServiceError).statusCode).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // E) snapshot() shape invariants
  // -------------------------------------------------------------------------

  describe("snapshot() shape invariants", () => {
    it("returns a generatedAt ISO string matching the injected clock", async () => {
      const nowMs = Date.parse("2026-06-27T12:00:00.000Z");

      const snap = await autopilotControlService({
        portfolioRoot: "/nonexistent-portfolio-" + Date.now(),
        worktreeRoot: "/nonexistent-wt-" + Date.now(),
        now: () => nowMs,
      }).snapshot();

      expect(snap.generatedAt).toBe("2026-06-27T12:00:00.000Z");
    });

    it("returns empty runs and worktrees for a portfolio with no repos", async () => {
      portfolioRoot = await mkdtemp(
        path.join(tmpdir(), "ap-ctrl-portfolio-empty-"),
      );

      const snap = await autopilotControlService({
        portfolioRoot,
        worktreeRoot: "/nonexistent-wt-" + Date.now(),
        now: () => Date.parse("2026-06-27T12:00:00.000Z"),
      }).snapshot();

      expect(snap.runs).toEqual([]);
      expect(snap.worktrees).toEqual([]);
    });
  });
});
