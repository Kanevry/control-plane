import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BarChart3 } from "lucide-react";
import { llmUsageApi } from "../api/llmUsage";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { EmptyState } from "../components/EmptyState";
import { PageSkeleton } from "../components/PageSkeleton";

const DAYS_OPTIONS = [7, 30, 90] as const;

const ROW_GRID = "grid grid-cols-[1fr_10ch_8ch] items-center gap-3 px-3 py-2";

const fmt = new Intl.NumberFormat();

function shortRepoName(url: string): string {
  // git@host:org/repo.git → org/repo
  // https://host/org/repo.git → org/repo
  return url
    .replace(/^git@[^:]+:/, "")
    .replace(/^https?:\/\/[^/]+\//, "")
    .replace(/\.git$/, "");
}

function modelLabel(model: string | null, effort: string | null): string {
  if (!model && !effort) return "unknown";
  if (!model) return effort ?? "unknown";
  if (!effort) return model;
  return `${model} · ${effort}`;
}

export function LlmUsage() {
  const { setBreadcrumbs } = useBreadcrumbs();
  const [days, setDays] = useState<number>(7);

  useEffect(() => {
    setBreadcrumbs([{ label: "LLM Usage" }]);
  }, [setBreadcrumbs]);

  const { data, isLoading, error } = useQuery({
    queryKey: ["portfolio", "llm-usage", days],
    queryFn: () => llmUsageApi.usage(days),
    refetchInterval: 15000,
  });

  if (isLoading) return <PageSkeleton variant="list" />;
  if (error) return <p className="text-sm text-destructive">{error.message}</p>;

  const DaysSelector = (
    <div className="flex items-center gap-1">
      {DAYS_OPTIONS.map((d) => (
        <button
          key={d}
          type="button"
          onClick={() => setDays(d)}
          className={[
            "px-2.5 py-1 text-xs border transition-colors",
            d === days
              ? "bg-foreground text-background border-foreground"
              : "border-border text-muted-foreground hover:text-foreground hover:border-foreground/40",
          ].join(" ")}
        >
          {d}d
        </button>
      ))}
    </div>
  );

  if (!data || data.totalThreads === 0) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          {DaysSelector}
        </div>
        <EmptyState
          icon={BarChart3}
          message="No Codex usage recorded in this window."
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Days selector + summary header */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {DaysSelector}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground ml-auto">
          <span>
            <span className="tabular-nums font-medium text-foreground">
              {fmt.format(data.totalTokens)}
            </span>{" "}
            tokens
          </span>
          <span>
            <span className="tabular-nums font-medium text-foreground">
              {fmt.format(data.totalThreads)}
            </span>{" "}
            threads
          </span>
          <span>last {data.windowDays}d</span>
        </div>
      </div>

      {/* By repo table */}
      <section aria-labelledby="by-repo-heading">
        <h2
          id="by-repo-heading"
          className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground mb-2"
        >
          By repository
        </h2>
        <div className="border border-border divide-y divide-border">
          <div
            className={`${ROW_GRID} text-[11px] font-medium uppercase tracking-wide text-muted-foreground`}
          >
            <span>Repo</span>
            <span className="text-right">Tokens</span>
            <span className="text-right">Threads</span>
          </div>
          {data.byRepo.map((row) => (
            <div key={row.gitOriginUrl} className={`${ROW_GRID} text-sm`}>
              <span
                className="truncate font-medium"
                title={row.gitOriginUrl}
              >
                {shortRepoName(row.gitOriginUrl)}
              </span>
              <span className="text-right tabular-nums text-muted-foreground">
                {fmt.format(row.tokens)}
              </span>
              <span className="text-right tabular-nums text-muted-foreground">
                {fmt.format(row.threads)}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* By model + reasoning effort table */}
      <section aria-labelledby="by-model-heading">
        <h2
          id="by-model-heading"
          className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground mb-2"
        >
          By model
        </h2>
        <div className="border border-border divide-y divide-border">
          <div
            className={`${ROW_GRID} text-[11px] font-medium uppercase tracking-wide text-muted-foreground`}
          >
            <span>Model · Effort</span>
            <span className="text-right">Tokens</span>
            <span className="text-right">Threads</span>
          </div>
          {data.byModel.map((row, i) => (
            <div
              key={`${row.model ?? "null"}:${row.reasoningEffort ?? "null"}:${i}`}
              className={`${ROW_GRID} text-sm`}
            >
              <span className="truncate font-medium">
                {modelLabel(row.model, row.reasoningEffort)}
              </span>
              <span className="text-right tabular-nums text-muted-foreground">
                {fmt.format(row.tokens)}
              </span>
              <span className="text-right tabular-nums text-muted-foreground">
                {fmt.format(row.threads)}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
