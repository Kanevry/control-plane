import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Radar } from "lucide-react";
import { portfolioApi, type PortfolioSession } from "../api/portfolio";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { EmptyState } from "../components/EmptyState";
import { PageSkeleton } from "../components/PageSkeleton";

const ROW_GRID = "grid grid-cols-[1.5fr_1.5fr_1fr_auto_auto] items-center gap-3 px-3 py-2";

function formatAge(seconds: number): string {
  if (!Number.isFinite(seconds)) return "—";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function StatusDot({ status }: { status: PortfolioSession["status"] }) {
  if (status === "live") {
    return (
      <span className="relative flex h-2 w-2" aria-label="live">
        <span className="animate-pulse absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-blue-500" />
      </span>
    );
  }
  return <span className="h-2 w-2 rounded-full bg-amber-500" aria-label="stale" />;
}

export function Portfolio() {
  const { setBreadcrumbs } = useBreadcrumbs();

  useEffect(() => {
    setBreadcrumbs([{ label: "Portfolio" }]);
  }, [setBreadcrumbs]);

  const { data, isLoading, error } = useQuery({
    queryKey: ["portfolio", "sessions"],
    queryFn: () => portfolioApi.sessions(),
    refetchInterval: 3000, // poll instead of WS for v1
  });

  if (isLoading) return <PageSkeleton variant="list" />;
  if (error) return <p className="text-sm text-destructive">{error.message}</p>;
  if (!data || data.sessions.length === 0) {
    return (
      <EmptyState
        icon={Radar}
        message="No session-orchestrator leases found across the portfolio."
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 text-foreground">
          <StatusDot status="live" /> {data.liveCount} live
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-amber-500" /> {data.staleCount} stale
        </span>
        <span>
          {data.hosts.length} host{data.hosts.length === 1 ? "" : "s"}: {data.hosts.join(", ")}
        </span>
        <span className="ml-auto truncate">root: {data.root}</span>
      </div>

      <div className="border border-border divide-y divide-border">
        <div
          className={`${ROW_GRID} text-[11px] font-medium uppercase tracking-wide text-muted-foreground`}
        >
          <span>Repo</span>
          <span>Branch</span>
          <span>Host</span>
          <span className="text-right">Heartbeat</span>
          <span className="text-right">PID</span>
        </div>
        {data.sessions.map((s) => (
          <div key={`${s.repo}:${s.sessionId}`} className={`${ROW_GRID} text-sm`}>
            <span className="flex items-center gap-2 font-medium truncate">
              <StatusDot status={s.status} />
              <span className="truncate">{s.repo}</span>
            </span>
            <span className="truncate text-muted-foreground" title={s.semanticSessionId}>
              {s.branch}
            </span>
            <span className="truncate text-muted-foreground">{s.host}</span>
            <span
              className={`text-right tabular-nums ${
                s.status === "stale"
                  ? "text-amber-600 dark:text-amber-400"
                  : "text-muted-foreground"
              }`}
            >
              {formatAge(s.ageSeconds)}
              {s.status === "stale" ? " · stale" : " ago"}
            </span>
            <span className="text-right tabular-nums text-muted-foreground">{s.pid}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
