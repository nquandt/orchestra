import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveFoundryConfig } from "./foundry-config.js";

const CONFIG_FILENAME = "azure-foundry.config.json";

describe("foundry-config precedence", () => {
  const saved: Record<string, string | undefined> = {};
  let testHome: string;
  let origCwd: string;

  beforeEach(() => {
    for (const key of [
      "HOME",
      "FOUNDRY_RESOURCE_ID",
      "FOUNDRY_PROJECT_ID",
      "FOUNDRY_AUTH_TYPE",
      "FOUNDRY_API_KEY",
      "ORCA_JOB_ID",
      "JOB_ID",
    ]) {
      saved[key] = process.env[key];
    }

    testHome = join(tmpdir(), `orca-foundry-home-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    mkdirSync(join(testHome, ".orca"), { recursive: true });
    process.env.HOME = testHome;
    origCwd = process.cwd();
    process.chdir(testHome);

    delete process.env.FOUNDRY_RESOURCE_ID;
    delete process.env.FOUNDRY_PROJECT_ID;
    delete process.env.FOUNDRY_AUTH_TYPE;
    delete process.env.FOUNDRY_API_KEY;
    delete process.env.ORCA_JOB_ID;
    delete process.env.JOB_ID;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    process.chdir(origCwd);
  });

  test("local: ~/.orca config wins over FOUNDRY_* env", async () => {
    writeFileSync(
      join(testHome, ".orca", CONFIG_FILENAME),
      JSON.stringify({
        resourceId: "from-orca-login",
        projectId: "from-orca-login",
        auth: { type: "api-key", apiKey: "file-key" },
      }),
    );
    process.env.FOUNDRY_RESOURCE_ID = "from-dot-env";
    process.env.FOUNDRY_PROJECT_ID = "from-dot-env";
    process.env.FOUNDRY_AUTH_TYPE = "api-key";
    process.env.FOUNDRY_API_KEY = "env-key";

    const cfg = resolveFoundryConfig();
    expect(cfg.resourceId).toBe("from-orca-login");
    expect(cfg.projectId).toBe("from-orca-login");
    expect(cfg.auth.type).toBe("api-key");
    if (cfg.auth.type === "api-key") expect(cfg.auth.apiKey).toBe("file-key");
    expect(cfg.source).toBe("file");
  });

  test("sandbox: FOUNDRY_* env wins over ~/.orca file", async () => {
    writeFileSync(
      join(testHome, ".orca", CONFIG_FILENAME),
      JSON.stringify({
        resourceId: "from-orca-login",
        projectId: "from-orca-login",
        auth: { type: "azure-identity" },
      }),
    );
    process.env.JOB_ID = "abc123";
    process.env.FOUNDRY_RESOURCE_ID = "worker-injected";
    process.env.FOUNDRY_PROJECT_ID = "worker-project";

    const cfg = resolveFoundryConfig();
    expect(cfg.resourceId).toBe("worker-injected");
    expect(cfg.projectId).toBe("worker-project");
    expect(cfg.source).toBe("env");
  });

  test("local: falls back to env when no config file", async () => {
    process.env.FOUNDRY_RESOURCE_ID = "env-only";
    process.env.FOUNDRY_PROJECT_ID = "env-proj";

    const cfg = resolveFoundryConfig();
    expect(cfg.resourceId).toBe("env-only");
    expect(cfg.source).toBe("env");
  });
});
