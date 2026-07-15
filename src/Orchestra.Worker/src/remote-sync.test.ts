import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkerContext } from "./context.js";
import { RemoteSyncFollowUpSource, buildRemoteSyncDirective, syncRemoteBranch } from "./remote-sync.js";
import type { FollowUpSource } from "@orchestra/harness";

const BRANCH = "feature/remote-test";

function sh(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function commitFile(cwd: string, name: string, content: string, message: string): void {
  writeFileSync(join(cwd, name), content);
  sh(cwd, ["add", "-A"]);
  sh(cwd, ["commit", "--no-gpg-sign", "-m", message]);
}

/** origin (bare) + sandbox clone + a "developer" clone that pushes mid-session. */
function setupRepos(): { sandbox: string; dev: string } {
  const root = mkdtempSync(join(tmpdir(), "remote-sync-"));
  const origin = join(root, "origin.git");
  execFileSync("git", ["init", "--bare", origin]);

  const dev = join(root, "dev");
  execFileSync("git", ["clone", origin, dev]);
  sh(dev, ["config", "user.email", "test@example.com"]);
  sh(dev, ["config", "user.name", "Test"]);
  sh(dev, ["config", "commit.gpgsign", "false"]);
  sh(dev, ["checkout", "-b", BRANCH]);
  commitFile(dev, "a.txt", "base\n", "base commit");
  sh(dev, ["push", "-u", "origin", BRANCH]);

  const sandbox = join(root, "sandbox");
  execFileSync("git", ["clone", "--branch", BRANCH, origin, sandbox]);
  sh(sandbox, ["config", "user.email", "worker@example.com"]);
  sh(sandbox, ["config", "user.name", "Worker"]);
  sh(sandbox, ["config", "commit.gpgsign", "false"]);

  return { sandbox, dev };
}

function makeCtx(repoDir: string): WorkerContext {
  return {
    cfg: { jobId: "job1", repoDir, workBranch: BRANCH, remoteSession: true },
    log: () => {},
    logError: () => {},
    emit: async () => {},
  } as unknown as WorkerContext;
}

describe("syncRemoteBranch", () => {
  test("returns null when already in sync", () => {
    const { sandbox } = setupRepos();
    expect(syncRemoteBranch(makeCtx(sandbox))).toBeNull();
  });

  test("fast-forwards when the human pushed and the sandbox has no new work", () => {
    const { sandbox, dev } = setupRepos();
    commitFile(dev, "b.txt", "human edit\n", "human: add b");
    sh(dev, ["push"]);

    const result = syncRemoteBranch(makeCtx(sandbox));
    expect(result?.outcome).toBe("fast-forward");
    expect(result?.commits).toContain("human: add b");
    expect(sh(sandbox, ["rev-parse", "HEAD"])).toBe(sh(dev, ["rev-parse", "HEAD"]));
  });

  test("merges when both sides committed different files", () => {
    const { sandbox, dev } = setupRepos();
    commitFile(sandbox, "agent.txt", "agent work\n", "agent: work");
    commitFile(dev, "human.txt", "human work\n", "human: work");
    sh(dev, ["push"]);

    const result = syncRemoteBranch(makeCtx(sandbox));
    expect(result?.outcome).toBe("merged");
    expect(sh(sandbox, ["log", "--oneline"])).toContain("human: work");
  });

  test("reports conflict and leaves MERGE_HEAD for the agent to resolve", () => {
    const { sandbox, dev } = setupRepos();
    commitFile(sandbox, "a.txt", "agent version\n", "agent: edit a");
    commitFile(dev, "a.txt", "human version\n", "human: edit a");
    sh(dev, ["push"]);

    const result = syncRemoteBranch(makeCtx(sandbox));
    expect(result?.outcome).toBe("conflict");
    // Merge in progress: the turn-boundary commit completes it after resolution.
    expect(sh(sandbox, ["status", "--porcelain"])).toContain("UU a.txt");
  });
});

describe("RemoteSyncFollowUpSource", () => {
  const queueSource = (texts: (string | null)[]): FollowUpSource => ({
    enqueue: () => {},
    waitForFollowUp: async () => texts.shift() ?? null,
  });

  test("prefixes the follow-up with a sync directive when remote commits landed", async () => {
    const { sandbox, dev } = setupRepos();
    commitFile(dev, "b.txt", "human edit\n", "human: add b");
    sh(dev, ["push"]);

    const source = new RemoteSyncFollowUpSource(queueSource(["continue please"]), makeCtx(sandbox));
    const item = await source.waitForFollowUp(1000);
    const text = typeof item === "string" ? item : (item?.text ?? "");
    expect(text).toContain("[[remote-sync]]");
    expect(text).toContain("human: add b");
    expect(text.endsWith("continue please")).toBe(true);
  });

  test("passes follow-ups through untouched when in sync", async () => {
    const { sandbox } = setupRepos();
    const source = new RemoteSyncFollowUpSource(queueSource(["just continue"]), makeCtx(sandbox));
    const item = await source.waitForFollowUp(1000);
    const text = typeof item === "string" ? item : (item?.text ?? "");
    expect(text).toBe("just continue");
  });

  test("returns null (idle timeout) without syncing", async () => {
    const { sandbox } = setupRepos();
    const source = new RemoteSyncFollowUpSource(queueSource([null]), makeCtx(sandbox));
    expect(await source.waitForFollowUp(10)).toBeNull();
  });
});

describe("buildRemoteSyncDirective", () => {
  test("conflict directive tells the agent to resolve markers first", () => {
    const text = buildRemoteSyncDirective({ outcome: "conflict", commits: "abc123 human: edit" }, BRANCH);
    expect(text).toContain("conflict");
    expect(text).toContain("abc123 human: edit");
  });
});
