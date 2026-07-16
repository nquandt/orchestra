import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildDryRunPlan, NO_PIPELINE_CONTRACT_MESSAGE, NO_PIPELINE_CONTRACT_REASON, runPipeline } from "./runner.ts";
import { DISCOVERY_FALLBACK_MESSAGE } from "./discovered-spec.ts";
import { orderSteps, stepCapabilityNeeds, stepDependencyIds } from "./dag.ts";
import { normalizeWorkflowSteps } from "./schema.ts";

describe("orderSteps", () => {
  test("orders steps by step-id needs", () => {
    const steps = normalizeWorkflowSteps([
      { id: "build", run: "echo build", needs: ["install"] },
      { id: "install", run: "echo install" },
    ]);
    expect(orderSteps(steps).map((step) => step.id)).toEqual(["install", "build"]);
  });

  test("throws on cyclic dependencies", () => {
    const steps = normalizeWorkflowSteps([
      { id: "a", run: "echo a", needs: ["b"] },
      { id: "b", run: "echo b", needs: ["a"] },
    ]);
    expect(() => orderSteps(steps)).toThrow(/cycle/i);
  });
});

describe("step needs", () => {
  test("separates capability and step dependencies", () => {
    const steps = normalizeWorkflowSteps([
      { id: "build", run: "dotnet build", needs: ["restore", "dotnet"] },
      { id: "restore", run: "dotnet restore" },
    ]);
    const stepIds = new Set(steps.map((step) => step.id));
    const build = steps[0]!;
    expect(stepDependencyIds(build, stepIds)).toEqual(["restore"]);
    expect(stepCapabilityNeeds(build, stepIds)).toEqual(["dotnet"]);
  });
});

describe("buildDryRunPlan", () => {
  test("skips steps that need unavailable capabilities", () => {
    const steps = normalizeWorkflowSteps([
      { id: "docker-step", run: "docker ps", needs: ["docker"] },
      { id: "local-step", run: "echo ok", needs: ["bun"] },
    ]);
    const plan = buildDryRunPlan(steps, new Set(["bun"]));
    expect(plan).toEqual([
      { stepId: "docker-step", run: "docker ps", action: "skip", reason: "missing capabilities: docker" },
      { stepId: "local-step", run: "echo ok", action: "run" },
    ]);
  });
});

describe("runPipeline", () => {
  let repoDir = "";

  afterEach(async () => {
    if (repoDir) {
      await rm(repoDir, { recursive: true, force: true });
      repoDir = "";
    }
  });

  async function writeContract(stepsYaml: string): Promise<string> {
    repoDir = await mkdtemp(join(tmpdir(), "orca-pipeline-"));
    const orchestraDir = join(repoDir, ".orchestra");
    await mkdir(orchestraDir, { recursive: true });
    await writeFile(
      join(orchestraDir, "pipeline.yaml"),
      `version: 1
contexts:
  sandbox:
    provides: [bun]
workflows:
  validate:
    steps:
${stepsYaml}
`,
    );
    return repoDir;
  }

  test("dry-run reports planned steps", async () => {
    const dir = await writeContract('      - id: hello\n        run: echo hello\n        needs: [bun]\n');
    const result = await runPipeline({ workflow: "validate", repoDir: dir, dryRun: true, context: "sandbox" });
    expect(result.success).toBe(true);
    expect(result.message).toContain("[run] hello: echo hello");
  });

  test("executes shell steps in order", async () => {
    const dir = await writeContract(
      [
        "      - id: one",
        "        run: echo one",
        "      - id: two",
        "        run: echo two",
        "        needs: [one]",
      ].join("\n"),
    );
    const result = await runPipeline({ workflow: "validate", repoDir: dir, context: "sandbox" });
    expect(result.success).toBe(true);
  });

  test("fails when a step exits non-zero", async () => {
    const dir = await writeContract('      - id: fail\n        run: exit 7\n');
    const result = await runPipeline({ workflow: "validate", repoDir: dir, context: "sandbox" });
    expect(result.success).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.message).toContain('failed at step "fail"');
  });

  test("uses discovered workflow when yaml is missing but repo has markers", async () => {
    repoDir = await mkdtemp(join(tmpdir(), "orca-pipeline-"));
    await writeFile(join(repoDir, "package.json"), JSON.stringify({ scripts: { build: "echo build" } }));
    await writeFile(join(repoDir, "package-lock.json"), "{}");
    const events: Array<{ type: string; reason?: string }> = [];
    const result = await runPipeline({
      workflow: "validate",
      repoDir,
      context: "sandbox",
      dryRun: true,
      onEvent: (event) => events.push(event),
    });
    expect(result.skipped).toBeFalsy();
    expect(result.success).toBe(true);
    expect(result.message).toContain(DISCOVERY_FALLBACK_MESSAGE);
    expect(result.message).toContain("[run] install-js");
    expect(events.some((e) => e.type === "pipeline.discovered")).toBe(true);
  });

  test("skips when no pipeline contract exists", async () => {
    repoDir = await mkdtemp(join(tmpdir(), "orca-pipeline-"));
    const events: Array<{ type: string; reason?: string }> = [];
    const result = await runPipeline({
      workflow: "validate",
      repoDir,
      context: "sandbox",
      onEvent: (event) => events.push(event),
    });
    expect(result.success).toBe(true);
    expect(result.skipped).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.message).toBe(NO_PIPELINE_CONTRACT_MESSAGE);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("pipeline.skipped");
    expect(events[0]?.reason).toBe(NO_PIPELINE_CONTRACT_REASON);
  });

  test("runs scripts/validate.sh via discovery when yaml is missing", async () => {
    repoDir = await mkdtemp(join(tmpdir(), "orca-pipeline-"));
    const scriptsDir = join(repoDir, "scripts");
    await mkdir(scriptsDir, { recursive: true });
    await writeFile(join(scriptsDir, "validate.sh"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });

    const result = await runPipeline({ workflow: "validate", repoDir, context: "sandbox" });
    expect(result.skipped).toBeFalsy();
    expect(result.success).toBe(false);
    expect(result.message).toContain(DISCOVERY_FALLBACK_MESSAGE);
    expect(result.failedStep).toBe("validate-sh");
  });
});
