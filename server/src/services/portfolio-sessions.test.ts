import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { portfolioSessionsService } from "./portfolio-sessions.js";

async function writeLease(root: string, repo: string, lease: Record<string, unknown>) {
  const dir = path.join(root, repo, ".orchestrator");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "session.lock"), JSON.stringify(lease), "utf8");
}

describe("portfolioSessionsService", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = "";
  });

  it("classifies live vs stale leases, derives the branch, and sorts live first", async () => {
    root = await mkdtemp(path.join(tmpdir(), "portfolio-"));
    const nowMs = Date.parse("2026-06-27T18:00:00.000Z");

    await writeLease(root, "agentic-cutter", {
      session_id: "s1",
      started_at: "2026-06-27T17:16:50.735Z",
      last_heartbeat: "2026-06-27T17:58:00.000Z", // 2 min ago -> live
      mode: "session",
      pid: 91208,
      host: "Bernhards-MacBook-Pro.local",
      ttl_hours: 4,
      semantic_session_id: "fix/keepmore-tilediff-160-2026-06-27-session-1",
    });
    await writeLease(root, "BuchhaltGenie", {
      session_id: "s2",
      started_at: "2026-06-21T10:36:59.286Z",
      last_heartbeat: "2026-06-21T10:36:59.286Z", // days ago -> stale
      mode: "session",
      pid: 79850,
      host: "Bernhards-MacBook-Pro.local",
      ttl_hours: 4,
      semantic_session_id: "develop-2026-06-21-session-1",
    });
    // A directory without an `.orchestrator/session.lock` is ignored.
    await mkdir(path.join(root, "no-orchestrator"), { recursive: true });

    const snap = await portfolioSessionsService({ root, now: () => nowMs }).snapshot();

    expect(snap.sessions).toHaveLength(2);
    expect(snap.liveCount).toBe(1);
    expect(snap.staleCount).toBe(1);
    expect(snap.sessions[0].repo).toBe("agentic-cutter");
    expect(snap.sessions[0].status).toBe("live");
    expect(snap.sessions[0].branch).toBe("fix/keepmore-tilediff-160");

    const bg = snap.sessions.find((s) => s.repo === "BuchhaltGenie");
    expect(bg?.status).toBe("stale");
    expect(bg?.branch).toBe("develop");
    expect(snap.hosts).toEqual(["Bernhards-MacBook-Pro.local"]);
  });

  it("returns an empty snapshot when the root has no leases", async () => {
    root = await mkdtemp(path.join(tmpdir(), "portfolio-empty-"));
    const snap = await portfolioSessionsService({
      root,
      now: () => Date.parse("2026-06-27T18:00:00.000Z"),
    }).snapshot();
    expect(snap.sessions).toEqual([]);
    expect(snap.liveCount).toBe(0);
    expect(snap.staleCount).toBe(0);
  });
});
