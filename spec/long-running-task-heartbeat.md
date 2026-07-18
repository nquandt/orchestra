# Long-Running Task Heartbeat

> **Status:** Implemented (Phase 1 of sandbox-validation-architecture)  
> **Related:** [sandbox-validation-architecture.md](sandbox-validation-architecture.md), [task-job-lifecycle.md](task-job-lifecycle.md)

## Problem

Long-running validation steps (e.g., `docker-api` builds, Testcontainers setup) can trigger **idle-suspend** on cloud sandboxes mid-step, causing:

- Job timeouts and mysterious failures
- Steps reporting hanging when actually waiting for infrastructure
- Difficult debugging (sandbox is `Stopped`, SQL still shows `Running`)

**Observed in job `4ee7e072419b` and others:** Validation step runs for 10+ minutes on `docker-api`, then sandbox idles and suspends, causing the job to fail with timeout-like symptoms.

## Solution

Emit **periodic heartbeat events** during long-running pipeline steps to signal ongoing activity and prevent idle-suspend thresholds.

### Architecture

```
executeStep()
  ├─ spawn process
  ├─ create StepHeartbeat
  ├─ heartbeat.start() ──┐
  ├─ await process       │ periodic (30s) heartbeat.emit()
  │                      │ when step > 10s
  └─ heartbeat.stop() ◄──┘
```

### Event flow

1. **Pipeline executor** (`@orchestra/pipeline`): Emits `pipeline.step.heartbeat` events
2. **Worker** (`Orchestra.Worker`): Forwards heartbeat to Service Bus
3. **Processor** (`Orchestra.Processor`): Receives heartbeat, persists to job-events table
4. **Sandbox platform**: Detects heartbeat activity, extends idle-suspend window

## Implementation

### 1. New event type: `pipeline.step.heartbeat`

**File:** `src/Orchestra.Pipeline/src/events.ts`

```typescript
export type PipelineEventType =
  | "pipeline.run.start"
  | "pipeline.run.end"
  | "pipeline.step.start"
  | "pipeline.step.output"
  | "pipeline.step.end"
  | "pipeline.step.heartbeat"  // ← NEW
  | "pipeline.skipped"
  | "pipeline.discovered";

export interface PipelineEvent {
  type: PipelineEventType;
  // ... existing fields
  elapsedMs?: number;  // ← NEW: elapsed time in ms for heartbeat events
}
```

### 2. Heartbeat timer: `StepHeartbeat` class

**File:** `src/Orchestra.Pipeline/src/step-heartbeat.ts`

```typescript
export interface HeartbeatConfig {
  intervalMs?: number;      // 30s default
  minDurationMs?: number;   // 10s default (only emit after this threshold)
}

export class StepHeartbeat {
  start(): void
  stop(): void
}
```

**Why `minDurationMs`?**

- Quick steps (< 10s) don't need heartbeats
- Reduces event volume for typical fast operations
- Configurable per-repo if needed (future)

### 3. Integration into `executeStep`

**File:** `src/Orchestra.Pipeline/src/executor.ts`

```typescript
export interface StepExecutionOptions {
  repoDir: string;
  env: NodeJS.ProcessEnv;
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
  onHeartbeat?: (elapsedMs: number) => void;      // ← NEW
  heartbeatConfig?: HeartbeatConfig;              // ← NEW
}

async function executeStep(
  step: ResolvedStep,
  options: StepExecutionOptions,
): Promise<StepExecutionResult> {
  // ... spawn process
  const heartbeat = new StepHeartbeat(
    (elapsedMs) => options.onHeartbeat?.(elapsedMs),
    options.heartbeatConfig,
  );
  heartbeat.start();
  try {
    // await process streams
  } finally {
    heartbeat.stop();
  }
}
```

### 4. Runner emits heartbeat events

**File:** `src/Orchestra.Pipeline/src/runner.ts`

In `runWorkflowSteps()`, pass `onHeartbeat` callback to `executeStep()`:

```typescript
const result = await executeStep(step, {
  repoDir,
  env,
  onOutput: (chunk, stream) => {
    emitPipelineEvent(onEvent, {
      type: "pipeline.step.output",
      // ...
    });
  },
  onHeartbeat: (elapsedMs) => {  // ← NEW
    emitPipelineEvent(onEvent, {
      type: "pipeline.step.heartbeat",
      workflow: workflowName,
      context,
      trigger,
      stepId: step.id,
      elapsedMs,
    });
  },
});
```

### 5. Worker forwards heartbeats to Service Bus

**File:** `src/Orchestra.Worker/src/pipeline-pre-push.ts`

Update `emitPipelineEvent()` to include `elapsedMs` in the emitted event:

```typescript
async function emitPipelineEvent(ctx: WorkerContext, event: PipelineEvent): Promise<void> {
  if (event.type === "pipeline.step.output") return; // still filtered

  await ctx.emit(event.type, {
    type: event.type,
    jobId: ctx.cfg.jobId,
    // ... existing fields
    elapsedMs: event.elapsedMs,  // ← NEW
  });
}
```

## Behavior

### Example: long `docker-api` step

```
[+0.0s] [run] docker-api: docker build -t myapp:test .
[+0.1s] [heartbeat] (1.2s elapsed)
...
[+10.0s] [heartbeat] (10.2s elapsed)  ← First heartbeat (10s > minDurationMs)
[+40.0s] [heartbeat] (40.3s elapsed)  ← Second heartbeat (30s interval)
[+70.0s] [heartbeat] (70.1s elapsed)  ← Third heartbeat
...
[+180.0s] [ok] docker-api (180123ms)
```

**Platform behavior:**

- Job-events table receives heartbeat rows with `eventType: "pipeline.step.heartbeat"`
- Processor logs heartbeat receipt (no special handling needed yet)
- Sandbox platform (ACR, ACA container) treats heartbeat as activity, extends idle window

## Future enhancements

### Phase 2: Feed UX

- Throttle heartbeat display in web job feed (every 3rd or 10th heartbeat?)
- Show step progress: `▶ docker-api (running 2:34)` instead of silent `▶ docker-api`

### Phase 3: Step timeout handling

- Allow steps to specify heartbeat interval: `heartbeatMs: 60000`
- Adjust `minDurationMs` based on expected step duration

### Phase 4: Adaptive tuning

- Monitor suspension incidents in real repos
- Adjust default intervals if 30s/10s proves inadequate

## Testing

Unit tests in `src/Orchestra.Pipeline/src/step-heartbeat.test.ts`:

```bash
bun test src/Orchestra.Pipeline/src/step-heartbeat.test.ts
```

Tests cover:

- Regular heartbeat emission at specified intervals
- Respect for `minDurationMs` threshold
- Increasing elapsed time reporting
- Default config construction

End-to-end validation:

```bash
./orca pipeline validate --context sandbox
```

Look for `pipeline.step.heartbeat` events in the validation output (not persisted, but passed through handler).

## Deployment notes

- **Backward compatible:** Heartbeat events are new and ignored by older processors
- **No schema migration needed:** JobEvent stores raw JSON
- **Performance:** ~0.1 KB per heartbeat event; negligible per job

## Related incidents

- **Job `4ee7e072419b`:** Timed out during long `docker-api` step
- **Job `ca5e911ec5aa`:** 11-minute shutdown validate, idle-suspend at 8 minutes
- **Dogfood pattern:** Long-running docker builds on constrained sandbox hardware

## Success metrics

| Metric | Baseline | Target |
|--------|----------|--------|
| False "hung" job count | ~1–2/week on dogfood | 0 (with proper monitoring) |
| Sandbox idle-suspend mid-step | Observed | Never (with heartbeat) |
| Heartbeat event volume | N/A | ~6–10/hour per long-running job |
