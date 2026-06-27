# Fork notes

control-plane is a fork of [paperclipai/paperclip](https://github.com/paperclipai/paperclip)
(MIT). The goal of the fork is a dashboard that natively understands an
AI-agent fleet driven by [session-orchestrator](https://github.com/Kanevry/session-orchestrator).

## Fork rule: add, don't edit

To keep rebases against a fast-moving upstream cheap:

- **Add, don't edit.** New features live in *new files*.
- **Minimal seams.** Touch upstream files by at most a line or two, only at
  obvious mount points, and list every such edit so a rebase conflict is
  trivial to resolve.

### Portfolio Session Board (shipped)

Reads each repo's `.orchestrator/session.lock` and shows which sessions are
live vs. stale, per host.

- **Endpoint:** `GET /api/portfolio/sessions` → `PortfolioSnapshot`
- **UI:** sidebar → **Portfolio**, polls every few seconds
- **Config:** `PORTFOLIO_ROOT` (default: current working directory)

New files:
- `server/src/services/portfolio-sessions.ts` (+ `.test.ts`)
- `server/src/routes/portfolio.ts`
- `ui/src/api/portfolio.ts`
- `ui/src/pages/Portfolio.tsx`

Upstream seams (1–2 lines each):
- `server/src/app.ts` — import + `api.use(portfolioRoutes())`
- `ui/src/App.tsx` — import + `<Route path="portfolio" …>`
- `ui/src/components/Sidebar.tsx` — icon import + nav item

### Codex LLM Usage (shipped)

Read-only token-usage/quota view sourced from the Codex CLI state DB (`~/.codex/state_5.sqlite`, table `threads`) via Node 24's built-in `node:sqlite`. Aggregates `tokens_used` by repo and by model+effort over a time window. Privacy: aggregates only — never reads `title`/`first_user_message`/`preview`.

- **Endpoint:** `GET /api/portfolio/llm-usage?days=7` → `LlmUsageSnapshot`
- **UI:** sidebar → **LLM Usage**, polls every 15s
- **Config:** `CODEX_STATE_DB` (default `~/.codex/state_5.sqlite`)

New files:
- `server/src/services/codex-usage.ts` (+ `.test.ts`)
- `server/src/routes/codex-usage.ts`
- `ui/src/api/llmUsage.ts`
- `ui/src/pages/LlmUsage.tsx`

Upstream seams (1–2 lines each):
- `server/src/app.ts` — mount
- `ui/src/App.tsx` — route
- `ui/src/components/Sidebar.tsx` — nav

### Autopilot Control (shipped)

Control panel for session-orchestrator's autopilot: live run + kill-switch monitoring, stale-worktree listing + GC, and start/stop of headless runs.

- **Endpoints:** `GET /api/portfolio/autopilot` (snapshot: runs, kill-switch catalog, worktrees, live pids); `POST /api/portfolio/autopilot/start` (spawns `<SO_ROOT>/scripts/autopilot.mjs --headless`), `POST .../stop` (SIGINT, verified via `ps` to target only autopilot processes), `POST .../gc-worktrees` (delegates to the canonical `gc-stale-worktrees.mjs --json`)
- **UI:** sidebar → **Autopilot**, polls every 5s; GC behind an AlertDialog confirm; Start has a dry-run default
- **Config:** `SO_ROOT` (default `~/Projects/session-orchestrator`), `SO_WORKTREE_ROOT`; by default both `~/.so-worktrees` and `$TMPDIR/so-worktrees` are scanned

New files:
- `server/src/services/autopilot-control.ts` (+ `.test.ts`)
- `server/src/routes/autopilot-control.ts`
- `ui/src/api/autopilotControl.ts`
- `ui/src/pages/AutopilotControl.tsx`

Upstream seams (1–2 lines each):
- `server/src/app.ts` — mount
- `ui/src/App.tsx` — route
- `ui/src/components/Sidebar.tsx` — nav

**Caveats (honest):** Stop is best-effort (applies at autopilot iteration boundaries). Draft-MR status is derived, not persisted. The canonical GC script operates on `$TMPDIR/so-worktrees`; the panel scans both roots so the two stay coherent.

## Keeping up with upstream

```bash
git fetch upstream
git rebase upstream/master   # resolve the few listed seams if they move
```

## Roadmap ideas

- Map orchestrator wave output → run summaries.
