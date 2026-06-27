import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Agentic Builders Control Plane — additive fork feature.
 *
 * Reads each portfolio repo's `.orchestrator/session.lock` (written by
 * session-orchestrator) and classifies sessions as live vs. stale across every
 * host. Filesystem-only, read-only, no DB and no company scope — kept in new
 * files so the fork stays cheap to rebase against upstream paperclip.
 */

const DEFAULT_PORTFOLIO_ROOT =
  process.env.PORTFOLIO_ROOT ??
  process.env.PAPERCLIP_PORTFOLIO_ROOT ?? // legacy alias
  process.cwd();

// session-orchestrator encodes leases as `<branch>-<YYYY-MM-DD>-session-<n>`.
const SEMANTIC_SUFFIX = /-\d{4}-\d{2}-\d{2}-session-\d+$/;

export interface SessionLease {
  session_id: string;
  started_at: string;
  last_heartbeat: string;
  mode: string;
  pid: number;
  host: string;
  ttl_hours: number;
  semantic_session_id: string;
}

export interface PortfolioSession {
  repo: string;
  sessionId: string;
  branch: string;
  semanticSessionId: string;
  mode: string;
  host: string;
  pid: number;
  startedAt: string;
  lastHeartbeat: string;
  ttlHours: number;
  ageSeconds: number;
  status: "live" | "stale";
}

export interface PortfolioSnapshot {
  generatedAt: string;
  root: string;
  liveCount: number;
  staleCount: number;
  hosts: string[];
  sessions: PortfolioSession[];
}

export interface PortfolioSessionsOptions {
  root?: string;
  /** Injectable clock (ms since epoch) for deterministic tests. */
  now?: () => number;
}

function deriveBranch(semanticSessionId: string): string {
  const stripped = semanticSessionId.replace(SEMANTIC_SUFFIX, "");
  return stripped.length > 0 ? stripped : semanticSessionId;
}

function isLease(value: unknown): value is SessionLease {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.session_id === "string" &&
    typeof v.last_heartbeat === "string" &&
    typeof v.host === "string" &&
    typeof v.semantic_session_id === "string"
  );
}

export function portfolioSessionsService(opts: PortfolioSessionsOptions = {}) {
  const root = opts.root ?? DEFAULT_PORTFOLIO_ROOT;
  const now = opts.now ?? Date.now;

  async function readLease(repo: string): Promise<SessionLease | null> {
    const lockPath = path.join(root, repo, ".orchestrator", "session.lock");
    try {
      const parsed: unknown = JSON.parse(await readFile(lockPath, "utf8"));
      return isLease(parsed) ? parsed : null;
    } catch {
      // No lock, unreadable, or malformed JSON — repo simply has no session.
      return null;
    }
  }

  function toSession(repo: string, lease: SessionLease): PortfolioSession {
    const heartbeatMs = Date.parse(lease.last_heartbeat);
    const ageSeconds = Number.isNaN(heartbeatMs)
      ? Number.POSITIVE_INFINITY
      : Math.max(0, Math.round((now() - heartbeatMs) / 1000));
    const ttlHours = typeof lease.ttl_hours === "number" ? lease.ttl_hours : 4;
    return {
      repo,
      sessionId: lease.session_id,
      branch: deriveBranch(lease.semantic_session_id),
      semanticSessionId: lease.semantic_session_id,
      mode: typeof lease.mode === "string" ? lease.mode : "session",
      host: lease.host,
      pid: lease.pid,
      startedAt: lease.started_at,
      lastHeartbeat: lease.last_heartbeat,
      ttlHours,
      ageSeconds,
      status: ageSeconds < ttlHours * 3600 ? "live" : "stale",
    };
  }

  async function listRepos(): Promise<string[]> {
    try {
      const entries = await readdir(root, { withFileTypes: true });
      return entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      return [];
    }
  }

  async function snapshot(): Promise<PortfolioSnapshot> {
    const repos = await listRepos();
    const resolved = await Promise.all(
      repos.map(async (repo) => {
        const lease = await readLease(repo);
        return lease ? toSession(repo, lease) : null;
      }),
    );
    const sessions = resolved.filter((s): s is PortfolioSession => s !== null);
    sessions.sort((a, b) => {
      if (a.status !== b.status) return a.status === "live" ? -1 : 1;
      return Date.parse(b.lastHeartbeat) - Date.parse(a.lastHeartbeat);
    });
    const hosts = [...new Set(sessions.map((s) => s.host))].sort();
    return {
      generatedAt: new Date(now()).toISOString(),
      root,
      liveCount: sessions.filter((s) => s.status === "live").length,
      staleCount: sessions.filter((s) => s.status === "stale").length,
      hosts,
      sessions,
    };
  }

  return { snapshot, readLease, listRepos };
}
