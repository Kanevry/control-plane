# Agentic Builders Control Plane

A **Fork & Hack of [paperclipai/paperclip](https://github.com/paperclipai/paperclip)**, adapted to be the
persistent control plane over Bernhard's portfolio — the "company" layer above
`session-orchestrator` (the "worker"), the `vault` (knowledge), `ai-gateway`
(LLM cost), and the always-on agents `Sven` and `BuilderBob`.

> Upstream stays `upstream` (GitHub). Our work lives on `origin`
> (`gitlab.gotzendorfer.at/infrastructure/control-plane`).

## Why fork instead of plain adapter

We want the dashboard to *natively know our world* — ingest session-orchestrator
JSONL/leases, read `ai-gateway` cost, and pre-seed an org chart of our real
agents. To keep rebases cheap against a fast-moving upstream, the rule is:

- **Add, don't edit.** New features live in *new files*.
- **Minimal seams.** Touch existing upstream files by ≤ a couple of lines, and
  only at obvious mount points. Every such edit is listed below so a rebase
  conflict is trivial to resolve.
- The session-orchestrator *execution* binding (autopilot-as-heartbeat) will be
  built against Paperclip's official **adapter contract** (`ServerAdapterModule`)
  so it can stay clean / upstreamable.

## Rebase

```bash
git fetch upstream
git rebase upstream/master      # resolve the few listed seams if they move
```

## Shipped: Portfolio Session Board (v1)

The first slice closes the biggest gap: ~19 concurrent Claude processes across 2
machines with **no live view**. This board reads every repo's
`.orchestrator/session.lock` and shows which sessions are live vs. stale, per host.

- **Endpoint:** `GET /api/portfolio/sessions` → `PortfolioSnapshot`
- **UI:** sidebar → **Portfolio** (`/{company}/portfolio`), polls every 3s
- **Config:** `PAPERCLIP_PORTFOLIO_ROOT` (default `/Users/bernhardgoetzendorfer/Projects`)

New files:
- `server/src/services/portfolio-sessions.ts` (+ `.test.ts`)
- `server/src/routes/portfolio.ts`
- `ui/src/api/portfolio.ts`
- `ui/src/pages/Portfolio.tsx`

Upstream seams (1–2 lines each):
- `server/src/app.ts` — import + `api.use(portfolioRoutes())`
- `ui/src/App.tsx` — import + `<Route path="portfolio" …>`
- `ui/src/components/Sidebar.tsx` — `Radar` icon import + nav item

## Run (dev)

```bash
pnpm install
pnpm dev:server      # Express API on :3100 (embedded Postgres auto-boots)
pnpm dev:ui          # Vite UI on :5173, proxies /api -> :3100
# open http://localhost:5173  →  sidebar → Portfolio
```

Run just the board's test:
```bash
pnpm --filter @paperclipai/server exec vitest run src/services/portfolio-sessions.test.ts
```

## Hosting

- **Dev / now:** local on the Mac (embedded PGlite, reads local `~/Projects/*`).
- **Prod / always-on:** the **service server (10.0.0.4)**, co-located with
  `ai-gateway` (the cost source) and Supabase Postgres, behind Caddy as
  `control-plane.gotzendorfer.at`. Not the GitLab box.
- **Data flow flip for prod:** the Macs *push* their `.orchestrator` lease/JSONL
  deltas to the control plane (launchd reporter or an SO hook) instead of the
  server reading Mac filesystems.

## Roadmap (next slices)

1. **ai-gateway budget view** — read `/admin/rate-limits` + `/admin/pool` → cost
   per repo/agent + pool saturation.
2. **Autopilot control** — start/stop/kill-switch state + worktree GC for
   `autopilot-multi`.
3. **Org chart of real employees** — Sven + BuilderBob as managed agents
   (http/process/cron-routine adapters) with health.
4. **session-orchestrator adapter** — autopilot run = a Paperclip heartbeat;
   map wave JSONL → `AdapterExecutionResult` (usage/cost/summary).
