import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Zap } from "lucide-react";
import { autopilotApi, type AutopilotRun } from "../api/autopilotControl";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { useToastActions } from "../context/ToastContext";
import { EmptyState } from "../components/EmptyState";
import { PageSkeleton } from "../components/PageSkeleton";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

const RUNS_GRID =
  "grid grid-cols-[2fr_auto_auto_auto_auto_auto_auto] items-center gap-3 px-3 py-2";
const WORKTREES_GRID = "grid grid-cols-[1.5fr_2fr_auto_auto] items-center gap-3 px-3 py-2";

// Copied from Portfolio.tsx — kept local to avoid shared-package coupling.
function formatAge(seconds: number): string {
  if (!Number.isFinite(seconds)) return "—";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function RunStatusBadge({ status }: { status: AutopilotRun["status"] }) {
  if (status === "running") {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="relative flex h-2 w-2" aria-label="running">
          <span className="animate-pulse absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-blue-500" />
        </span>
        <span className="text-xs font-medium text-blue-600 dark:text-blue-400">running</span>
      </span>
    );
  }
  if (status === "completed") {
    return <span className="text-xs text-muted-foreground">completed</span>;
  }
  return (
    <span className="text-xs font-medium text-amber-600 dark:text-amber-400">unknown</span>
  );
}

function KillSwitchBadge({ value }: { value: string }) {
  return (
    <span
      className="inline-flex items-center rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-900/30 dark:text-red-400"
      title={value}
    >
      {value}
    </span>
  );
}

export function AutopilotControl() {
  const { setBreadcrumbs } = useBreadcrumbs();
  const { pushToast } = useToastActions();
  const queryClient = useQueryClient();

  const [showStartForm, setShowStartForm] = useState(false);
  const [startRepo, setStartRepo] = useState("");
  const [startDryRun, setStartDryRun] = useState(true);

  useEffect(() => {
    setBreadcrumbs([{ label: "Autopilot" }]);
  }, [setBreadcrumbs]);

  const { data, isLoading, error } = useQuery({
    queryKey: ["portfolio", "autopilot"],
    queryFn: () => autopilotApi.snapshot(),
    refetchInterval: 5000,
  });

  const startMutation = useMutation({
    mutationFn: (body: {
      repo: string;
      maxSessions?: number;
      maxHours?: number;
      dryRun?: boolean;
    }) => autopilotApi.start(body),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["portfolio", "autopilot"] });
      pushToast({
        title: result.dryRun
          ? `Dry-run started for ${result.repo} (pid ${result.pid})`
          : `Autopilot started for ${result.repo} (pid ${result.pid})`,
        tone: "success",
      });
      setShowStartForm(false);
      setStartRepo("");
      setStartDryRun(true);
    },
    onError: (err) => {
      pushToast({
        title: "Failed to start autopilot",
        body: err instanceof Error ? err.message : "Unknown error",
        tone: "error",
      });
    },
  });

  const stopMutation = useMutation({
    mutationFn: (pid: number) => autopilotApi.stop(pid),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["portfolio", "autopilot"] });
      pushToast({
        title: `Autopilot stopped (pid ${result.pid}, ${result.signal})`,
        tone: "success",
      });
    },
    onError: (err) => {
      pushToast({
        title: "Failed to stop autopilot",
        body: err instanceof Error ? err.message : "Unknown error",
        tone: "error",
      });
    },
  });

  const gcMutation = useMutation({
    mutationFn: (apply: boolean) => autopilotApi.gcWorktrees(apply),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["portfolio", "autopilot"] });
      const resultStr =
        result.result != null ? JSON.stringify(result.result) : undefined;
      pushToast({
        title: result.dryRun ? "GC dry-run complete" : "Stale worktrees removed",
        ...(resultStr != null ? { body: resultStr } : {}),
        tone: "success",
      });
    },
    onError: (err) => {
      pushToast({
        title: "GC failed",
        body: err instanceof Error ? err.message : "Unknown error",
        tone: "error",
      });
    },
  });

  if (isLoading) return <PageSkeleton variant="list" />;
  if (error) return <p className="text-sm text-destructive">{(error as Error).message}</p>;

  const runs = data?.runs ?? [];
  const worktrees = data?.worktrees ?? [];
  const availableRepos = [
    ...new Set([...runs.map((r) => r.repo), ...worktrees.map((w) => w.repo)]),
  ];

  if (runs.length === 0 && worktrees.length === 0) {
    return (
      <EmptyState
        icon={Zap}
        message="No autopilot runs or worktrees found across the portfolio."
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* ── Toolbar ────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex flex-col gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowStartForm((prev) => !prev)}
            aria-expanded={showStartForm}
          >
            <Zap className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Start autopilot
          </Button>
          {showStartForm && (
            <form
              className="flex flex-wrap items-end gap-2 rounded-md border border-border bg-muted/40 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!startRepo.trim()) return;
                startMutation.mutate({ repo: startRepo.trim(), dryRun: startDryRun });
              }}
            >
              <div className="flex flex-col gap-1">
                <label htmlFor="start-repo" className="text-xs font-medium">
                  Repository
                </label>
                <input
                  id="start-repo"
                  list="start-repo-datalist"
                  value={startRepo}
                  onChange={(e) => setStartRepo(e.target.value)}
                  placeholder={availableRepos[0] ?? "owner/repo"}
                  required
                  className="h-8 w-52 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                <datalist id="start-repo-datalist">
                  {availableRepos.map((r) => (
                    <option key={r} value={r} />
                  ))}
                </datalist>
              </div>
              <div className="flex items-center gap-1.5 pb-1">
                <input
                  id="start-dry-run"
                  type="checkbox"
                  checked={startDryRun}
                  onChange={(e) => setStartDryRun(e.target.checked)}
                  className="h-4 w-4 rounded"
                />
                <label htmlFor="start-dry-run" className="text-xs">
                  Dry-run
                </label>
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={startMutation.isPending || !startRepo.trim()}
              >
                {startMutation.isPending ? "Starting…" : "Start"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowStartForm(false)}
              >
                Cancel
              </Button>
            </form>
          )}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Stop is best-effort (applies at iteration boundaries). Draft-MR status is derived.
        </p>
      </div>

      {/* ── Runs section ───────────────────────────────────────────────── */}
      {runs.length > 0 && (
        <section aria-labelledby="runs-heading">
          <h2
            id="runs-heading"
            className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground"
          >
            Runs ({runs.length})
          </h2>
          <div className="divide-y divide-border border border-border">
            {/* Header */}
            <div
              className={`${RUNS_GRID} text-[11px] font-medium uppercase tracking-wide text-muted-foreground`}
            >
              <span>Repo</span>
              <span>Status</span>
              <span>Kill switch</span>
              <span className="text-right">Iter</span>
              <span className="text-right">Duration</span>
              <span className="text-right">Tokens</span>
              <span />
            </div>
            {runs.map((run) => (
              <div
                key={`${run.repo}:${run.runId ?? "pending"}`}
                className={`${RUNS_GRID} text-sm`}
              >
                <span className="truncate font-medium" title={run.repo}>
                  {run.repo}
                </span>
                <RunStatusBadge status={run.status} />
                <span>
                  {run.killSwitch != null ? (
                    <KillSwitchBadge value={run.killSwitch} />
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </span>
                <span className="text-right tabular-nums text-muted-foreground">
                  {run.iterationsCompleted ?? "—"}
                </span>
                <span className="text-right tabular-nums text-muted-foreground">
                  {run.durationSeconds != null ? formatAge(run.durationSeconds) : "—"}
                </span>
                <span className="text-right tabular-nums text-muted-foreground">
                  {run.tokensUsed != null ? run.tokensUsed.toLocaleString() : "—"}
                </span>
                {/*
                  Stop is wired when the snapshot carries a pid.
                  Without pid the button stays disabled (SIGINT target unknown).
                */}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={
                    run.pid == null ||
                    (stopMutation.isPending && stopMutation.variables === run.pid)
                  }
                  title={run.pid == null ? "no pid in snapshot" : undefined}
                  onClick={() => {
                    if (run.pid != null) stopMutation.mutate(run.pid);
                  }}
                  className="ml-auto"
                >
                  {stopMutation.isPending && stopMutation.variables === run.pid
                    ? "Stopping…"
                    : "Stop"}
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ── Worktrees section ──────────────────────────────────────────── */}
      {worktrees.length > 0 && (
        <section aria-labelledby="worktrees-heading">
          <div className="mb-2 flex items-center justify-between">
            <h2
              id="worktrees-heading"
              className="text-xs font-medium uppercase tracking-wide text-muted-foreground"
            >
              Worktrees ({worktrees.length})
            </h2>
            <div className="flex items-center gap-2">
              {/* Dry-run: preview without removing anything */}
              <Button
                variant="ghost"
                size="sm"
                disabled={gcMutation.isPending}
                onClick={() => gcMutation.mutate(false)}
              >
                {gcMutation.isPending && gcMutation.variables === false
                  ? "Running…"
                  : "Dry-run GC"}
              </Button>
              {/* Apply GC: destructive, guarded by AlertDialog confirm */}
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="outline" size="sm" disabled={gcMutation.isPending}>
                    {gcMutation.isPending && gcMutation.variables === true
                      ? "Removing…"
                      : "Apply GC"}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Remove stale worktrees?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This will permanently remove stale git worktrees from disk. Run "Dry-run GC"
                      first to preview what will be removed. This action cannot be undone.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      onClick={() => gcMutation.mutate(true)}
                    >
                      Remove worktrees
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          </div>
          <div className="divide-y divide-border border border-border">
            {/* Header */}
            <div
              className={`${WORKTREES_GRID} text-[11px] font-medium uppercase tracking-wide text-muted-foreground`}
            >
              <span>Repo / Issue</span>
              <span>Path</span>
              <span className="text-right">Age</span>
              <span />
            </div>
            {worktrees.map((wt) => (
              <div key={wt.path} className={`${WORKTREES_GRID} text-sm`}>
                <span className="truncate font-medium">
                  {wt.repo}
                  {wt.issue ? (
                    <span className="text-muted-foreground"> #{wt.issue}</span>
                  ) : null}
                </span>
                <span
                  className="truncate font-mono text-xs text-muted-foreground"
                  title={wt.path}
                >
                  {wt.path}
                </span>
                <span
                  className={`text-right tabular-nums ${
                    wt.stale
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-muted-foreground"
                  }`}
                >
                  {formatAge(wt.ageSeconds)}
                </span>
                <span>
                  {wt.stale && (
                    <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">
                      stale
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
