import { describe, expect, test } from "bun:test";
import { resolveWorkflowForTrigger } from "./resolve.ts";
import type { PipelineSpec } from "./schema.ts";

const spec: PipelineSpec = {
  version: 1,
  workflows: {
    validate: {
      triggers: {
        "pre-push": {
          mode: "strict",
          paths: {
            include: ["**/*"],
            exclude: ["spec/**"],
          },
        },
      },
      steps: [{ run: "echo validate" }],
    },
    "validate-frontend": {
      triggers: { "pre-push": { mode: "warn" } },
      steps: [{ run: "echo frontend" }],
    },
  },
};

describe("resolveWorkflowForTrigger", () => {
  test("skips pre-push when only excluded paths changed", () => {
    const result = resolveWorkflowForTrigger(spec, "validate", "pre-push", ["spec/readme.md"]);
    expect(result.skipped).toBe(true);
    expect(result.reason).toContain("excluded");
  });

  test("honors pre-push mode=skip", () => {
    const skipSpec: PipelineSpec = {
      version: 1,
      workflows: {
        validate: {
          triggers: { "pre-push": { mode: "skip" } },
          steps: [{ run: "echo" }],
        },
      },
    };
    const result = resolveWorkflowForTrigger(skipSpec, "validate", "pre-push", ["src/a.ts"]);
    expect(result.skipped).toBe(true);
    expect(result.mode).toBe("skip");
  });
});
