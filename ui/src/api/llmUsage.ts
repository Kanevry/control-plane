import { api } from "./client";

// Mirrors server/src/services/codex-usage.ts. Defined locally (rather than in
// @paperclipai/shared) to keep this fork feature self-contained and cheap to
// rebase against upstream.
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

export const llmUsageApi = {
  usage: (days = 7) => api.get<LlmUsageSnapshot>(`/portfolio/llm-usage?days=${days}`),
};
