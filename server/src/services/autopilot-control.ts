import { spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Agentic Builders Control Plane — autopilot fleet cockpit (read-side).
 *
 * Scans the portfolio for session-orchestrator autopilot run history
 * (`<repo>/.orchestrator/metrics/autopilot.jsonl`) and live worktrees
 * (`<worktreeRoot>/<repoBasename>/<issueIid>/`).
 *
 * READ-ONLY snapshot only. Mutations (start/stop/GC) are added by a later wave
 * as new methods on the returned service object.
 */

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const DEFAULT_PORTFOLIO_ROOT =
  process.env.PORTFOLIO_ROOT ??
  process.env.PAPERCLIP_PORTFOLIO_ROOT ?? // legacy alias
  process.cwd();

const DEFAULT_SO_ROOT =
  process.env.SO_ROOT ??
  path.join(os.homedir(), "Projects/session-orchestrator");

/** Age threshold (seconds) beyond which a worktree dir is considered stale. */
const STALE_AGE_SECONDS = 7 * 24 * 3600;

/**
 * If a JSONL line has no `completed_at` but was started within this window,
 * the run is considered still in progress ("running").
 */
const RUNNING_MAX_AGE_SECONDS = 24 * 3600;

// ---------------------------------------------------------------------------
// Kill-switch catalog (canonical identifiers used by session-orchestrator)
// ---------------------------------------------------------------------------

export const KILL_SWITCH_CATALOG = [
  "MAX_SESSIONS_REACHED",
  "MAX_HOURS_EXCEEDED",
  "RESOURCE_OVERLOAD",
  "LOW_CONFIDENCE_FALLBACK",
  "USER_ABORT",
  "TOKEN_BUDGET_EXCEEDED",
  "STALL_TIMEOUT",
  "SPIRAL",
  "FAILED_WAVE",
  "CARRYOVER_TOO_HIGH",
] as const;

export type KillSwitch = (typeof KILL_SWITCH_CATALOG)[number];

// ---------------------------------------------------------------------------
// Public interfaces
// ---------------------------------------------------------------------------

export interface AutopilotRun {
  repo: string;
  runId: string | null;
  startedAt: string | null;
  completedAt: string | null;
  killSwitch: string | null;
  killSwitchDetail: string | null;
  iterationsCompleted: number | null;
  durationSeconds: number | null;
  tokensUsed: number | null;
  status: "running" | "completed" | "unknown";
  /**
   * PID of the live autopilot process when detected via pgrep (best-effort).
   * Present only on currently-running processes; completed runs omit this field.
   */
  pid?: number;
}

export interface AutopilotWorktree {
  repo: string;
  issue: string;
  path: string;
  ageSeconds: number;
  stale: boolean;
  /**
   * Absolute path of the worktree root directory this entry was found under.
   * Helps the UI distinguish between ~/.so-worktrees and $TMPDIR/so-worktrees.
   */
  root?: string;
}

export interface AutopilotSnapshot {
  generatedAt: string;
  killSwitchCatalog: string[];
  runs: AutopilotRun[];
  worktrees: AutopilotWorktree[];
}

export interface AutopilotControlOptions {
  portfolioRoot?: string;
  worktreeRoot?: string;
  /** Override for SO_ROOT (session-orchestrator root dir). */
  soRoot?: string;
  /** Injectable clock (ms since epoch) for deterministic tests. */
  now?: () => number;
}

// ---------------------------------------------------------------------------
// Mutation types
// ---------------------------------------------------------------------------

export interface StartOptions {
  repo: string;
  maxSessions?: number;
  maxHours?: number;
  dryRun?: boolean;
}

export type StartResult = {
  ok: true;
  pid: number;
  repo: string;
  dryRun: boolean;
};

export type StopResult =
  | { ok: true; pid: number; signal: "SIGINT" }
  | { ok: false; message: string };

export type GcResult = {
  ok: true;
  dryRun: boolean;
  result: unknown;
};

/**
 * Thrown by service mutation methods when input validation fails or a
 * precondition is unmet (e.g. script not found, non-autopilot pid).
 * The `statusCode` maps directly to an HTTP response status.
 */
export class AutopilotServiceError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "AutopilotServiceError";
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Raw shape of a single autopilot.jsonl line (loosely typed). */
interface RawAutopilotLine {
  autopilot_run_id?: unknown;
  started_at?: unknown;
  completed_at?: unknown;
  kill_switch?: unknown;
  kill_switch_detail?: unknown;
  iterations_completed?: unknown;
  duration_seconds?: unknown;
  total_tokens_used?: unknown;
}

function asStr(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function asNum(v: unknown): number | null {
  return typeof v === "number" ? v : null;
}

function parseLastLine(content: string): RawAutopilotLine | null {
  const lines = content.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length === 0) return null;
  try {
    return JSON.parse(lines[lines.length - 1]) as RawAutopilotLine;
  } catch {
    // Malformed JSON on last line — skip.
    return null;
  }
}

function deriveStatus(
  raw: RawAutopilotLine,
  now: () => number,
): "running" | "completed" | "unknown" {
  if (raw.completed_at) return "completed";
  const startedAt = asStr(raw.started_at);
  if (startedAt !== null) {
    const startedMs = Date.parse(startedAt);
    if (!Number.isNaN(startedMs)) {
      const ageSeconds = (now() - startedMs) / 1000;
      if (ageSeconds <= RUNNING_MAX_AGE_SECONDS) return "running";
    }
  }
  return "unknown";
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function autopilotControlService(opts: AutopilotControlOptions = {}) {
  const portfolioRoot = opts.portfolioRoot ?? DEFAULT_PORTFOLIO_ROOT;
  const soRoot = opts.soRoot ?? DEFAULT_SO_ROOT;
  const now = opts.now ?? Date.now;

  /**
   * Which worktree roots to scan.
   *
   * Priority (highest first):
   *  1. opts.worktreeRoot    — explicit caller override (single root, keeps tests deterministic)
   *  2. SO_WORKTREE_ROOT env — single root, backward-compat for existing deployments
   *  3. default              — scan BOTH known roots so the panel matches what GC targets:
   *                            ~/.so-worktrees         (user-home, the historical default)
   *                            $TMPDIR/so-worktrees    (what gc-stale-worktrees.mjs actually targets)
   */
  const worktreeRoots: string[] = (() => {
    if (opts.worktreeRoot !== undefined) {
      return [opts.worktreeRoot];
    }
    if (process.env.SO_WORKTREE_ROOT !== undefined) {
      return [process.env.SO_WORKTREE_ROOT];
    }
    return [
      path.join(os.homedir(), ".so-worktrees"),
      path.join(os.tmpdir(), "so-worktrees"),
    ];
  })();

  // -------------------------------------------------------------------------
  // Live-process detection (best-effort, never throws)
  // -------------------------------------------------------------------------

  /**
   * Spawn a command (arg-array, never shell string) and return its stdout as a
   * string. Resolves to "" on any error or non-zero exit — callers must treat
   * empty output as "nothing found", not as a failure.
   */
  function spawnStdout(cmd: string, args: string[]): Promise<string> {
    return new Promise<string>((resolve) => {
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
      } catch {
        resolve("");
        return;
      }
      let out = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        out += chunk.toString();
      });
      child.on("close", () => resolve(out));
      child.on("error", () => resolve(""));
    });
  }

  /**
   * Resolve the current working directory of a process using lsof on macOS.
   * Returns null if lsof is unavailable, the process no longer exists, or output
   * cannot be parsed.
   */
  async function getCwdForPid(pid: number): Promise<string | null> {
    const out = await spawnStdout("lsof", [
      "-a",
      "-p",
      String(pid),
      "-d",
      "cwd",
      "-Fn",
    ]);
    // lsof output includes lines like:
    //   p<pid>
    //   fcwd
    //   n/actual/path/to/cwd
    const nLine = out.split("\n").find((l) => l.startsWith("n"));
    if (!nLine) return null;
    const cwd = nLine.slice(1).trim();
    return cwd.length > 0 ? cwd : null;
  }

  /**
   * Detects running session-orchestrator autopilot processes via pgrep.
   * Returns a Map of repo-basename → pid.
   *
   * Entirely best-effort: if pgrep/lsof are missing or return nothing, the
   * map will simply be empty and the snapshot continues normally.
   */
  async function detectLiveRepoPids(): Promise<Map<string, number>> {
    const repoPidMap = new Map<string, number>();
    try {
      const [autopilotOut, multiOut] = await Promise.all([
        spawnStdout("pgrep", ["-f", "scripts/autopilot.mjs"]),
        spawnStdout("pgrep", ["-f", "scripts/autopilot-multi.mjs"]),
      ]);

      const pids = new Set<number>();
      for (const line of [...autopilotOut.split("\n"), ...multiOut.split("\n")]) {
        const trimmed = line.trim();
        if (trimmed) {
          const pid = parseInt(trimmed, 10);
          if (!Number.isNaN(pid) && pid > 0) pids.add(pid);
        }
      }

      await Promise.all(
        [...pids].map(async (pid) => {
          try {
            const cwd = await getCwdForPid(pid);
            if (cwd) {
              const repo = path.basename(cwd);
              if (repo && repo !== "." && repo !== "/") {
                // Prefer the first found pid for a repo (pgrep lists parent then child).
                if (!repoPidMap.has(repo)) {
                  repoPidMap.set(repo, pid);
                }
              }
            }
          } catch {
            // lsof failed for this pid — skip silently.
          }
        }),
      );
    } catch {
      // pgrep spawn itself failed (e.g. on non-macOS/Linux without pgrep) — return empty.
    }
    return repoPidMap;
  }

  // -------------------------------------------------------------------------
  // Run scanning
  // -------------------------------------------------------------------------

  async function listPortfolioRepos(): Promise<string[]> {
    try {
      const entries = await readdir(portfolioRoot, { withFileTypes: true });
      return entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      return [];
    }
  }

  async function readRun(repo: string): Promise<AutopilotRun | null> {
    const jsonlPath = path.join(
      portfolioRoot,
      repo,
      ".orchestrator",
      "metrics",
      "autopilot.jsonl",
    );
    try {
      const content = await readFile(jsonlPath, "utf8");
      const raw = parseLastLine(content);
      if (raw === null) return null;
      return {
        repo,
        runId: asStr(raw.autopilot_run_id),
        startedAt: asStr(raw.started_at),
        completedAt: asStr(raw.completed_at),
        killSwitch: asStr(raw.kill_switch),
        killSwitchDetail: asStr(raw.kill_switch_detail),
        iterationsCompleted: asNum(raw.iterations_completed),
        durationSeconds: asNum(raw.duration_seconds),
        tokensUsed: asNum(raw.total_tokens_used),
        status: deriveStatus(raw, now),
      };
    } catch {
      // File absent, unreadable, or empty — repo simply has no autopilot history.
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // Worktree scanning
  // -------------------------------------------------------------------------

  /**
   * Scan a single worktree root directory and append found worktrees to `result`.
   * The `root` field on each entry records which root it came from.
   * Silently skips if the root does not exist.
   */
  async function scanWorktreeRoot(
    rootDir: string,
    result: AutopilotWorktree[],
    seenPaths: Set<string>,
  ): Promise<void> {
    let repoNames: string[];
    try {
      const entries = await readdir(rootDir, { withFileTypes: true });
      repoNames = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      // Root does not exist yet or is unreadable — skip silently.
      return;
    }

    await Promise.all(
      repoNames.map(async (repo) => {
        const repoDir = path.join(rootDir, repo);
        let issueNames: string[];
        try {
          const entries = await readdir(repoDir, { withFileTypes: true });
          issueNames = entries.filter((e) => e.isDirectory()).map((e) => e.name);
        } catch {
          return;
        }

        await Promise.all(
          issueNames.map(async (issue) => {
            const wtPath = path.join(repoDir, issue);
            // Deduplicate by resolved absolute path in case two roots point to
            // the same physical directory (e.g. symlinks).
            const resolved = path.resolve(wtPath);
            if (seenPaths.has(resolved)) return;
            seenPaths.add(resolved);

            try {
              const stats = await stat(wtPath);
              const ageSeconds = Math.max(
                0,
                Math.round((now() - stats.mtimeMs) / 1000),
              );
              result.push({
                repo,
                issue,
                path: wtPath,
                ageSeconds,
                stale: ageSeconds >= STALE_AGE_SECONDS,
                root: rootDir,
              });
            } catch {
              // Directory disappeared between readdir and stat — skip.
            }
          }),
        );
      }),
    );
  }

  async function listWorktrees(): Promise<AutopilotWorktree[]> {
    const result: AutopilotWorktree[] = [];
    const seenPaths = new Set<string>();

    // Scan all roots in parallel; each root is independent.
    await Promise.all(
      worktreeRoots.map((root) => scanWorktreeRoot(root, result, seenPaths)),
    );

    // Sort: stale first, then by descending age.
    result.sort((a, b) => {
      if (a.stale !== b.stale) return a.stale ? -1 : 1;
      return b.ageSeconds - a.ageSeconds;
    });

    return result;
  }

  // -------------------------------------------------------------------------
  // Snapshot (public, read-only)
  // -------------------------------------------------------------------------

  async function snapshot(): Promise<AutopilotSnapshot> {
    const repos = await listPortfolioRepos();
    const [runResults, worktrees, liveRepoPids] = await Promise.all([
      Promise.all(repos.map((repo) => readRun(repo))),
      listWorktrees(),
      detectLiveRepoPids(),
    ]);

    // Build a mutable map keyed by repo so we can inject pids without duplicates.
    const runsByRepo = new Map<string, AutopilotRun>();
    for (const run of runResults) {
      if (run !== null) runsByRepo.set(run.repo, run);
    }

    // For each live process: augment an existing JSONL run with its pid, or
    // emit a lightweight synthetic run when no JSONL history exists yet.
    const syntheticRuns: AutopilotRun[] = [];
    for (const [repo, pid] of liveRepoPids) {
      const existing = runsByRepo.get(repo);
      if (existing) {
        // Override status to "running" and inject the real pid.
        runsByRepo.set(repo, { ...existing, status: "running", pid });
      } else {
        // No JSONL entry yet (brand-new run) — emit a minimal synthetic entry.
        syntheticRuns.push({
          repo,
          runId: null,
          startedAt: null,
          completedAt: null,
          killSwitch: null,
          killSwitchDetail: null,
          iterationsCompleted: null,
          durationSeconds: null,
          tokensUsed: null,
          status: "running",
          pid,
        });
      }
    }

    // Merge: JSONL-derived runs (possibly augmented) + brand-new synthetic runs.
    const runs: AutopilotRun[] = [...runsByRepo.values(), ...syntheticRuns];

    // Sort: running first, then completed, then unknown; within each group
    // sort by startedAt descending (most recent first).
    const statusOrder: Record<AutopilotRun["status"], number> = {
      running: 0,
      completed: 1,
      unknown: 2,
    };
    runs.sort((a, b) => {
      const orderDiff = statusOrder[a.status] - statusOrder[b.status];
      if (orderDiff !== 0) return orderDiff;
      const aMs = a.startedAt ? Date.parse(a.startedAt) : 0;
      const bMs = b.startedAt ? Date.parse(b.startedAt) : 0;
      return bMs - aMs;
    });

    return {
      generatedAt: new Date(now()).toISOString(),
      killSwitchCatalog: [...KILL_SWITCH_CATALOG],
      runs,
      worktrees,
    };
  }

  // ---------------------------------------------------------------------------
  // Mutations — start / stop / gcWorktrees
  // ---------------------------------------------------------------------------

  /**
   * Spawns the session-orchestrator autopilot loop for a single portfolio repo
   * in a detached, fire-and-forget process.
   *
   * Security invariants:
   * - `repo` is validated as a single path segment before joining with portfolioRoot.
   * - The spawned command is passed as an argument array — never a shell string.
   */
  async function start(startOpts: StartOptions): Promise<StartResult> {
    const { repo, maxSessions, maxHours, dryRun = false } = startOpts;

    // --- Validate repo: single path segment, no traversal -----------------
    if (
      typeof repo !== "string" ||
      repo.length === 0 ||
      repo.includes("/") ||
      repo.includes("\\") ||
      repo === ".." ||
      repo === "." ||
      path.isAbsolute(repo)
    ) {
      throw new AutopilotServiceError(
        400,
        "repo must be a single path segment (no slashes, no .., not absolute)",
      );
    }
    // Defence-in-depth: resolved path must stay inside portfolioRoot.
    const resolvedPortfolioRoot = path.resolve(portfolioRoot);
    const repoDir = path.resolve(portfolioRoot, repo);
    if (
      repoDir !== resolvedPortfolioRoot &&
      !repoDir.startsWith(resolvedPortfolioRoot + path.sep)
    ) {
      throw new AutopilotServiceError(400, "repo path traversal detected");
    }

    // --- Validate repoDir exists and is a directory -----------------------
    let repoDirStat: Awaited<ReturnType<typeof stat>>;
    try {
      repoDirStat = await stat(repoDir);
    } catch {
      throw new AutopilotServiceError(
        400,
        `repo directory not found: ${repoDir}`,
      );
    }
    if (!repoDirStat.isDirectory()) {
      throw new AutopilotServiceError(
        400,
        `repo path is not a directory: ${repoDir}`,
      );
    }

    // --- Validate numeric opts --------------------------------------------
    if (
      maxSessions !== undefined &&
      (!Number.isInteger(maxSessions) || maxSessions <= 0)
    ) {
      throw new AutopilotServiceError(
        400,
        "maxSessions must be a positive integer",
      );
    }
    if (
      maxHours !== undefined &&
      (!Number.isInteger(maxHours) || maxHours <= 0)
    ) {
      throw new AutopilotServiceError(
        400,
        "maxHours must be a positive integer",
      );
    }

    // --- Verify autopilot.mjs exists ---------------------------------------
    const autopilotScript = path.join(soRoot, "scripts", "autopilot.mjs");
    try {
      await stat(autopilotScript);
    } catch {
      throw new AutopilotServiceError(
        400,
        `autopilot.mjs not found at ${autopilotScript} (set SO_ROOT)`,
      );
    }

    // --- Spawn detached ----------------------------------------------------
    const args: string[] = [autopilotScript, "--headless"];
    if (maxSessions !== undefined) args.push(`--max-sessions=${maxSessions}`);
    if (maxHours !== undefined) args.push(`--max-hours=${maxHours}`);
    if (dryRun) args.push("--dry-run");

    const child = spawn("node", args, {
      cwd: repoDir,
      detached: true,
      stdio: "ignore",
    });
    child.unref();

    if (child.pid === undefined) {
      throw new Error("Failed to spawn autopilot process (pid undefined)");
    }

    return { ok: true, pid: child.pid, repo, dryRun };
  }

  /**
   * Sends SIGINT to a running autopilot process.
   *
   * Security invariant: verifies via `ps` that the target pid is actually an
   * autopilot process before sending any signal — never SIGINTs an arbitrary pid.
   */
  async function stop(pid: number): Promise<StopResult> {
    // --- Validate pid is a positive integer --------------------------------
    if (!Number.isInteger(pid) || pid <= 0) {
      throw new AutopilotServiceError(400, "pid must be a positive integer");
    }

    // --- Verify pid is an autopilot process via ps (arg array) ------------
    const command = await new Promise<string>((resolve, reject) => {
      const ps = spawn("ps", ["-p", String(pid), "-o", "command="], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      let out = "";
      ps.stdout?.on("data", (chunk: Buffer) => {
        out += chunk.toString();
      });
      ps.on("close", (code) => {
        if (code !== 0) {
          resolve(""); // process not found
        } else {
          resolve(out.trim());
        }
      });
      ps.on("error", reject);
    });

    if (!command) {
      return { ok: false, message: `pid ${pid} not found` };
    }

    if (!command.includes("autopilot")) {
      throw new AutopilotServiceError(
        400,
        `pid ${pid} is not an autopilot process`,
      );
    }

    // --- Send SIGINT -------------------------------------------------------
    try {
      process.kill(pid, "SIGINT");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ESRCH") {
        return { ok: false, message: `pid ${pid} not found` };
      }
      throw err;
    }

    return { ok: true, pid, signal: "SIGINT" };
  }

  /**
   * Runs the canonical gc-stale-worktrees.mjs script in dry-run (default) or
   * apply mode. Passes --json to get machine-readable output; parses and returns
   * the structured result.
   */
  async function gcWorktrees(apply: boolean = false): Promise<GcResult> {
    const gcScript = path.join(soRoot, "scripts", "gc-stale-worktrees.mjs");
    try {
      await stat(gcScript);
    } catch {
      throw new AutopilotServiceError(
        400,
        `gc-stale-worktrees.mjs not found at ${gcScript} (set SO_ROOT)`,
      );
    }

    const args: string[] = [gcScript, "--json"];
    if (apply) args.push("--apply");
    const dryRun = !apply;

    const raw = await new Promise<string>((resolve, reject) => {
      const child = spawn("node", args, {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.on("close", (code) => {
        if (code !== 0) {
          reject(
            new Error(
              `gc-stale-worktrees.mjs exited with code ${code}: ${stderr.trim()}`,
            ),
          );
        } else {
          resolve(stdout);
        }
      });
      child.on("error", reject);
    });

    let result: unknown;
    try {
      result = JSON.parse(raw) as unknown;
    } catch {
      // Script output was not valid JSON — return as raw string.
      result = { raw };
    }

    return { ok: true, dryRun, result };
  }

  return { snapshot, start, stop, gcWorktrees };
}
