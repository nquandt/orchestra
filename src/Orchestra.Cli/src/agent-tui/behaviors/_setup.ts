import { mock } from "bun:test";

export const runPipeline = mock(async (opts?: {
  onEvent?: (event: {
    type: string;
    workflow: string;
    context: string;
    stepId?: string;
    run?: string;
    output?: string;
    stream?: string;
    success?: boolean;
    exitCode?: number;
    durationMs?: number;
    failedStep?: string;
  }) => void;
}) => {
  opts?.onEvent?.({
    type: "pipeline.run.start",
    workflow: "validate",
    context: "sandbox",
  });
  opts?.onEvent?.({
    type: "pipeline.step.start",
    workflow: "validate",
    context: "sandbox",
    stepId: "test",
    run: "echo ok",
  });
  opts?.onEvent?.({
    type: "pipeline.step.end",
    workflow: "validate",
    context: "sandbox",
    stepId: "test",
    success: true,
    exitCode: 0,
    durationMs: 1,
  });
  opts?.onEvent?.({
    type: "pipeline.run.end",
    workflow: "validate",
    context: "sandbox",
    success: true,
    durationMs: 1,
  });
  return {
    success: true,
    exitCode: 0,
    workflow: "validate",
    context: "sandbox" as const,
    message: "Validation passed (validate, sandbox)",
  };
});

mock.module("@orchestra/pipeline", () => ({
  runPipeline,
  formatDiscoverySummary: () => "",
  discoverRepo: () => ({
    repoDir: process.cwd(),
    markers: [],
    capabilities: new Set<string>(),
    packageManager: "npm" as const,
    jsRoot: null,
  }),
  hasDiscoveredWorkflow: () => false,
}));
