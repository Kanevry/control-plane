import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";

/**
 * Agentic Builders Control Plane — additive fork feature.
 *
 * Reads the Codex CLI state DB (`~/.codex/state_5.sqlite`) in read-only mode
 * and aggregates token usage over a sliding time window.
 *
 * PRIVACY: Only aggregate-relevant columns are read (tokens_used,
 * git_origin_url, model, reasoning_effort, updated_at). Raw prompt-content
 * columns are never selected — see the allowlist in the task spec.
 */

const DEFAULT_DB_PATH =
  process.env.CODEX_STATE_DB ??
  path.join(os.homedir(), ".codex", "state_5.sqlite");

export const MIN_DAYS = 1;
export const MAX_DAYS = 365;
export const DEFAULT_DAYS = 7;

export interface LlmUsageByRepo {
  gitOriginUrl: string;
  tokens: number;
  threads: number;
}

export interface LlmUsageByModel {
  model: string | null;
  reasoningEffort: string | null;
  tokens: number;
  threads: number;
}

export interface LlmUsageSnapshot {
  generatedAt: string;
  windowDays: number;
  totalTokens: number;
  totalThreads: number;
  byRepo: LlmUsageByRepo[];
  byModel: LlmUsageByModel[];
}

export interface CodexUsageOptions {
  dbPath?: string;
  /** Injectable clock — returns current time in milliseconds since epoch. */
  now?: () => number;
}

export function clampDays(days: number): number {
  if (!Number.isFinite(days) || Number.isNaN(days)) return DEFAULT_DAYS;
  return Math.max(MIN_DAYS, Math.min(MAX_DAYS, Math.round(days)));
}

function emptySnapshot(windowDays: number, generatedAt: string): LlmUsageSnapshot {
  return {
    generatedAt,
    windowDays,
    totalTokens: 0,
    totalThreads: 0,
    byRepo: [],
    byModel: [],
  };
}

export function codexUsageService(opts: CodexUsageOptions = {}) {
  const dbPath = opts.dbPath ?? DEFAULT_DB_PATH;
  const now = opts.now ?? Date.now;

  function usage(days: number = DEFAULT_DAYS): LlmUsageSnapshot {
    const windowDays = clampDays(days);
    const generatedAt = new Date(now()).toISOString();
    // `updated_at` column stores Unix epoch in SECONDS.
    const windowStart = Math.floor(now() / 1000 - windowDays * 86400);

    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });

      // ── by repo ──────────────────────────────────────────────────────────
      // git_origin_url IS NOT NULL: local/context-less threads are excluded from
      // the per-repo breakdown but their tokens still count in the window totals.
      // COALESCE(tokens_used,0): SUM already ignores NULLs, but explicit coalesce
      // makes the intent clear and guards against future schema changes.
      const byRepoRaw = db
        .prepare(
          `SELECT git_origin_url, SUM(COALESCE(tokens_used,0)) AS tokens, COUNT(*) AS threads
           FROM threads
           WHERE updated_at >= ? AND git_origin_url IS NOT NULL
           GROUP BY git_origin_url
           ORDER BY tokens DESC`,
        )
        .all(windowStart) as Array<{
        git_origin_url: string;
        tokens: number;
        threads: number;
      }>;

      const byRepo: LlmUsageByRepo[] = byRepoRaw.map((row) => ({
        gitOriginUrl: row.git_origin_url,
        tokens: row.tokens ?? 0,
        threads: row.threads ?? 0,
      }));

      // ── by model + reasoning effort ───────────────────────────────────────
      // COALESCE(model,'unknown') / COALESCE(reasoning_effort,'unknown'): null
      // columns from older Codex CLI versions or partially-written rows must
      // be collapsed into a single 'unknown' bucket so the UI never receives
      // null strings. The GROUP BY must also use the COALESCE expression so all
      // null-model rows are grouped together rather than each being a separate
      // bucket (SQLite treats NULL != NULL in GROUP BY otherwise).
      const byModelRaw = db
        .prepare(
          `SELECT COALESCE(model,'unknown') AS model,
                  COALESCE(reasoning_effort,'unknown') AS reasoning_effort,
                  SUM(COALESCE(tokens_used,0)) AS tokens,
                  COUNT(*) AS threads
           FROM threads
           WHERE updated_at >= ?
           GROUP BY COALESCE(model,'unknown'), COALESCE(reasoning_effort,'unknown')
           ORDER BY tokens DESC`,
        )
        .all(windowStart) as Array<{
        model: string;
        reasoning_effort: string;
        tokens: number;
        threads: number;
      }>;

      const byModel: LlmUsageByModel[] = byModelRaw.map((row) => ({
        model: row.model,
        reasoningEffort: row.reasoning_effort,
        tokens: row.tokens ?? 0,
        threads: row.threads ?? 0,
      }));

      // ── window totals ─────────────────────────────────────────────────────
      // Intentionally does NOT filter git_origin_url IS NOT NULL — null-origin
      // (local / context-less) threads must still be counted in the window totals
      // even though they are excluded from the byRepo breakdown.
      const totalsRaw = db
        .prepare(
          `SELECT SUM(COALESCE(tokens_used,0)) AS tokens, COUNT(*) AS threads
           FROM threads
           WHERE updated_at >= ?`,
        )
        .get(windowStart) as { tokens: number | null; threads: number } | undefined;

      const totalTokens = totalsRaw?.tokens ?? 0;
      const totalThreads = totalsRaw?.threads ?? 0;

      return {
        generatedAt,
        windowDays,
        totalTokens,
        totalThreads,
        byRepo,
        byModel,
      };
    } catch {
      // DB missing, unreadable, or incompatible schema — return a safe empty snapshot.
      return emptySnapshot(windowDays, generatedAt);
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close errors — read-only DB, nothing to flush.
      }
    }
  }

  return { usage };
}
