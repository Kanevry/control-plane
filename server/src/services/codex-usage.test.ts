import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clampDays,
  codexUsageService,
  DEFAULT_DAYS,
  MAX_DAYS,
  MIN_DAYS,
} from "./codex-usage.js";

// ── Fixed clock ────────────────────────────────────────────────────────────────
// All fixture timestamps and the injectable `now` function use this value so
// window-boundary arithmetic is deterministic across test environments.
const nowMs = Date.parse("2026-06-27T18:00:00.000Z"); // 1751047200000
const nowS = Math.floor(nowMs / 1000); // seconds

// 1 day ago — inside any ≤7-day window
const withinWindow = nowS - 1 * 86400;
// 60 days ago — always outside the 7-day window
const outsideWindow = nowS - 60 * 86400;

// ── Fixture setup ──────────────────────────────────────────────────────────────
// Row inventory (id → role):
//   r1  repoA  1 000 tokens  gpt-5.5/xhigh   within window
//   r2  repoA    500 tokens  gpt-5.5/xhigh   within window
//   r3  repoB    800 tokens  gpt-5.5/medium  within window
//   r4  null     200 tokens  gpt-5.5/xhigh   within window  (local/no-origin)
//   r5  repoA    100 tokens  NULL/NULL        within window  (tests coalesce)
//   r6  repoA  9 999 tokens  gpt-5.5/xhigh   OUTSIDE window (must be excluded)
//
// Expected totals (r1–r5 only):
//   totalTokens  = 1000 + 500 + 800 + 200 + 100 = 2 600
//   totalThreads = 5
//
// Expected byRepo (null-origin r4 excluded):
//   repoA  tokens = 1000 + 500 + 100 = 1 600  threads = 3
//   repoB  tokens = 800                        threads = 1
//
// Expected byModel (all 5 in-window rows):
//   gpt-5.5 / xhigh    tokens = 1000 + 500 + 200 = 1 700  threads = 3
//   gpt-5.5 / medium   tokens = 800                        threads = 1
//   unknown / unknown   tokens = 100                        threads = 1

describe("codexUsageService", () => {
  let tmp = "";
  let dbPath = "";

  beforeEach(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), "codex-usage-"));
    dbPath = path.join(tmp, "state.sqlite");

    // Build fixture using node:sqlite (same module the service uses internally).
    // PRIVACY: no title / first_user_message / preview columns are created here.
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE threads (
        id                TEXT,
        tokens_used       INTEGER,
        git_origin_url    TEXT,
        git_branch        TEXT,
        model             TEXT,
        reasoning_effort  TEXT,
        updated_at        INTEGER,
        created_at        INTEGER,
        cwd               TEXT,
        archived          INTEGER
      )
    `);

    const ins = db.prepare(
      `INSERT INTO threads
         (id, tokens_used, git_origin_url, model, reasoning_effort, updated_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );

    ins.run("r1", 1000, "git@host:a.git", "gpt-5.5", "xhigh", withinWindow, withinWindow);
    ins.run("r2", 500, "git@host:a.git", "gpt-5.5", "xhigh", withinWindow, withinWindow);
    ins.run("r3", 800, "git@host:b.git", "gpt-5.5", "medium", withinWindow, withinWindow);
    ins.run("r4", 200, null, "gpt-5.5", "xhigh", withinWindow, withinWindow);
    ins.run("r5", 100, "git@host:a.git", null, null, withinWindow, withinWindow);
    ins.run("r6", 9999, "git@host:a.git", "gpt-5.5", "xhigh", outsideWindow, outsideWindow);

    db.close();
  });

  afterEach(async () => {
    if (tmp) await rm(tmp, { recursive: true, force: true });
    tmp = "";
    dbPath = "";
  });

  // ── Window totals ────────────────────────────────────────────────────────────

  describe("usage(7) — window totals", () => {
    it("counts all 5 in-window threads regardless of git_origin_url", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      expect(snap.totalThreads).toBe(5);
    });

    it("sums tokens for all 5 in-window threads including the null-origin thread", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      // r1(1000) + r2(500) + r3(800) + r4(200) + r5(100) = 2600
      expect(snap.totalTokens).toBe(2600);
    });

    it("excludes the out-of-window row from totalTokens", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      // r6 carries 9999 tokens; if included the total would be 11599, not 2600
      expect(snap.totalTokens).toBe(2600);
    });

    it("excludes the out-of-window row from totalThreads", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      expect(snap.totalThreads).toBe(5);
    });

    it("reflects the requested windowDays in the snapshot", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      expect(snap.windowDays).toBe(7);
    });

    it("serialises generatedAt as an ISO-8601 string matching the injected clock", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      expect(snap.generatedAt).toBe("2026-06-27T18:00:00.000Z");
    });
  });

  // ── byRepo ───────────────────────────────────────────────────────────────────

  describe("usage(7) — byRepo", () => {
    it("returns exactly 2 repos (null-origin thread is excluded)", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      expect(snap.byRepo).toHaveLength(2);
    });

    it("sums both repoA rows and the null-model repoA row into a single repoA entry", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      const repoA = snap.byRepo.find((r) => r.gitOriginUrl === "git@host:a.git");
      // r1(1000) + r2(500) + r5(100) = 1600
      expect(repoA?.tokens).toBe(1600);
      expect(repoA?.threads).toBe(3);
    });

    it("reports repoB with its single in-window thread", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      const repoB = snap.byRepo.find((r) => r.gitOriginUrl === "git@host:b.git");
      expect(repoB?.tokens).toBe(800);
      expect(repoB?.threads).toBe(1);
    });

    it("sorts byRepo by tokens descending — repoA before repoB", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      expect(snap.byRepo[0].gitOriginUrl).toBe("git@host:a.git");
      expect(snap.byRepo[1].gitOriginUrl).toBe("git@host:b.git");
    });

    it("does not include a null gitOriginUrl entry in byRepo", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      expect(snap.byRepo.every((r) => r.gitOriginUrl !== null)).toBe(true);
    });
  });

  // ── byModel ──────────────────────────────────────────────────────────────────

  describe("usage(7) — byModel", () => {
    it("produces 3 model buckets from 5 in-window rows", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      expect(snap.byModel).toHaveLength(3);
    });

    it("groups gpt-5.5/xhigh across repoA and the null-origin thread", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      const bucket = snap.byModel.find(
        (m) => m.model === "gpt-5.5" && m.reasoningEffort === "xhigh",
      );
      // r1(1000) + r2(500) + r4(200) = 1700, 3 threads
      expect(bucket?.tokens).toBe(1700);
      expect(bucket?.threads).toBe(3);
    });

    it("reports gpt-5.5/medium for the single repoB thread", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      const bucket = snap.byModel.find(
        (m) => m.model === "gpt-5.5" && m.reasoningEffort === "medium",
      );
      expect(bucket?.tokens).toBe(800);
      expect(bucket?.threads).toBe(1);
    });

    it("coalescses NULL model + NULL reasoning_effort to 'unknown'/'unknown'", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      const bucket = snap.byModel.find(
        (m) => m.model === "unknown" && m.reasoningEffort === "unknown",
      );
      expect(bucket?.tokens).toBe(100);
      expect(bucket?.threads).toBe(1);
    });

    it("emits no null model values in byModel (COALESCE enforced)", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      expect(snap.byModel.every((m) => m.model !== null)).toBe(true);
    });

    it("emits no null reasoningEffort values in byModel (COALESCE enforced)", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      expect(snap.byModel.every((m) => m.reasoningEffort !== null)).toBe(true);
    });

    it("sorts byModel by tokens descending — gpt-5.5/xhigh first", () => {
      const snap = codexUsageService({ dbPath, now: () => nowMs }).usage(7);
      expect(snap.byModel[0].model).toBe("gpt-5.5");
      expect(snap.byModel[0].reasoningEffort).toBe("xhigh");
    });
  });

  // ── clampDays ────────────────────────────────────────────────────────────────

  describe("clampDays", () => {
    it("clampDays(0) returns MIN_DAYS", () => {
      expect(clampDays(0)).toBe(MIN_DAYS);
    });

    it("clampDays(9999) returns MAX_DAYS", () => {
      expect(clampDays(9999)).toBe(MAX_DAYS);
    });

    it("clampDays(NaN) returns DEFAULT_DAYS", () => {
      expect(clampDays(NaN)).toBe(DEFAULT_DAYS);
    });

    it("clampDays with a value in range passes through unchanged", () => {
      expect(clampDays(30)).toBe(30);
    });

    it("MIN_DAYS is 1", () => {
      expect(MIN_DAYS).toBe(1);
    });

    it("MAX_DAYS is 365", () => {
      expect(MAX_DAYS).toBe(365);
    });

    it("DEFAULT_DAYS is 7", () => {
      expect(DEFAULT_DAYS).toBe(7);
    });
  });

  // ── Missing DB — graceful fallback ───────────────────────────────────────────

  describe("missing DB", () => {
    it("returns a zero-value snapshot and does not throw when the DB path does not exist", () => {
      const snap = codexUsageService({ dbPath: "/nonexistent/x.sqlite" }).usage(7);
      expect(snap.totalTokens).toBe(0);
      expect(snap.totalThreads).toBe(0);
      expect(snap.byRepo).toEqual([]);
      expect(snap.byModel).toEqual([]);
      expect(snap.windowDays).toBe(7);
    });
  });
});
