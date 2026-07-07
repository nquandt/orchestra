import { describe, expect, test } from "bun:test";
import { buildValidateResolvePrompt, type ValidateRunReport } from "./validate-prompt.js";

describe("buildValidateResolvePrompt", () => {
  test("includes failed step output and session goal", () => {
    const report: ValidateRunReport = {
      workflow: "validate",
      context: "sandbox",
      success: false,
      failedStep: "build",
      message: 'Workflow "validate" failed at step "build"',
      steps: [
        { id: "install-js", run: "bun install", success: true, output: "" },
        {
          id: "build",
          run: "dotnet build src/Orchestra.Api/Orchestra.Api.csproj",
          success: false,
          exitCode: 1,
          output: "error CS1002: ; expected",
        },
      ],
    };

    const prompt = buildValidateResolvePrompt({
      report,
      sessionGoal: "Fix compile errors in Api",
    });

    expect(prompt).toContain("Fix compile errors in Api");
    expect(prompt).toContain("Failed step: build");
    expect(prompt).toContain("CS1002");
    expect(prompt).toContain("orca pipeline validate --context sandbox");
    expect(prompt).toContain("Steps that already passed");
    expect(prompt).toContain("install-js");
    expect(prompt).toContain("failed step only");
  });
});
