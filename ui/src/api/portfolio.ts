import { api } from "./client";

// Mirrors server/src/services/portfolio-sessions.ts. Defined locally (rather
// than in @paperclipai/shared) to keep this fork feature self-contained and
// cheap to rebase against upstream.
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

export const portfolioApi = {
  sessions: () => api.get<PortfolioSnapshot>("/portfolio/sessions"),
};
