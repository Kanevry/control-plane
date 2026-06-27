import { api } from "./client";

// Mirrors server/src/services/autopilot-control.ts. Defined locally (rather
// than in @paperclipai/shared) to keep this fork feature self-contained and
// cheap to rebase against upstream.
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
  /** Present only when the server includes pid in the snapshot (best-effort). */
  pid?: number;
}

export interface AutopilotWorktree {
  repo: string;
  issue: string;
  path: string;
  ageSeconds: number;
  stale: boolean;
}

export interface AutopilotSnapshot {
  generatedAt: string;
  killSwitchCatalog: string[];
  runs: AutopilotRun[];
  worktrees: AutopilotWorktree[];
}

export const autopilotApi = {
  snapshot: () => api.get<AutopilotSnapshot>("/portfolio/autopilot"),
  start: (body: { repo: string; maxSessions?: number; maxHours?: number; dryRun?: boolean }) =>
    api.post<{ ok: boolean; pid: number; repo: string; dryRun: boolean }>(
      "/portfolio/autopilot/start",
      body,
    ),
  stop: (pid: number) =>
    api.post<{ ok: boolean; pid: number; signal: string }>("/portfolio/autopilot/stop", { pid }),
  gcWorktrees: (apply: boolean) =>
    api.post<{ ok: boolean; dryRun: boolean; result: unknown }>(
      "/portfolio/autopilot/gc-worktrees",
      { apply },
    ),
};
