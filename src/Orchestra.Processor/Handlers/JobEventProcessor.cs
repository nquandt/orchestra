using System.Text.Json;
using Azure.Messaging.ServiceBus;
using Orchestra.Data;
using Orchestra.Orchestration.Messaging;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;

namespace Orchestra.Processor.Handlers;

/// <summary>
/// Background Service Bus consumer for the "job-events" queue: appends events to the
/// event log and drives job/task lifecycle transitions (extracted verbatim from
/// Program.cs — ADR-13 part 2).
/// </summary>
public class JobEventProcessor : BackgroundService
{
    private readonly ILogger<JobEventProcessor> _logger;
    private readonly ServiceBusClient _sbClient;
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly JobPullRequestService _prService;
    private readonly JobEventPublisher _publisher;
    private readonly ISystemScopeFactory _systemScopes;
    private readonly SchedulerOptions _schedulerOptions;
    private long _received = 0;
    private long _completed = 0;
    private long _failed = 0;

    public JobEventProcessor(
        ILogger<JobEventProcessor> logger,
        ServiceBusClient sbClient,
        IServiceScopeFactory scopeFactory,
        JobPullRequestService prService,
        JobEventPublisher publisher,
        ISystemScopeFactory systemScopes,
        SchedulerOptions schedulerOptions)
    {
        _logger = logger;
        _sbClient = sbClient;
        _scopeFactory = scopeFactory;
        _prService = prService;
        _publisher = publisher;
        _systemScopes = systemScopes;
        _schedulerOptions = schedulerOptions;
    }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        _logger.LogInformation("JobEventProcessor starting. SB namespace: {Ns}",
            _sbClient.FullyQualifiedNamespace);

        ServiceBusReceiver receiver;
        try
        {
            receiver = _sbClient.CreateReceiver("job-events",
                new ServiceBusReceiverOptions { ReceiveMode = ServiceBusReceiveMode.PeekLock });
            _logger.LogInformation("Receiver created for queue: job-events");
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to create receiver");
            return;
        }

        while (!ct.IsCancellationRequested)
        {
            try
            {
                var messages = await receiver.ReceiveMessagesAsync(
                    maxMessages: 10, maxWaitTime: TimeSpan.FromSeconds(5), cancellationToken: ct);

                if (messages.Count > 0)
                    _logger.LogInformation("Received {Count} messages (total received={Total})",
                        messages.Count, _received + messages.Count);

                foreach (var msg in messages)
                {
                    _received++;
                    var bodyPreview = msg.Body.ToString();
                    bodyPreview = bodyPreview.Length > 100 ? bodyPreview[..100] : bodyPreview;
                    _logger.LogInformation(
                        "Processing msg #{Seq} id={Id} deliveryCount={DC} bodyPreview={Body}",
                        _received, msg.MessageId, msg.DeliveryCount, bodyPreview);

                    try
                    {
                        await ProcessAsync(msg, ct);
                        await receiver.CompleteMessageAsync(msg, ct);
                        _completed++;
                        _logger.LogInformation("Completed msg {Id} (completed={C} failed={F})",
                            msg.MessageId, _completed, _failed);
                    }
                    catch (Exception ex)
                    {
                        _failed++;
                        _logger.LogError(ex,
                            "FAILED msg {Id} deliveryCount={DC} body={Body} (completed={C} failed={F})",
                            msg.MessageId, msg.DeliveryCount,
                            msg.Body.ToString().Length > 300 ? msg.Body.ToString()[..300] : msg.Body.ToString(),
                            _completed, _failed);
                        await receiver.AbandonMessageAsync(msg, cancellationToken: ct);
                    }
                }

                // Periodic stats log
                if (_received % 50 == 0 && _received > 0)
                    _logger.LogInformation("Stats: received={R} completed={C} failed={F}",
                        _received, _completed, _failed);
            }
            catch (OperationCanceledException) { break; }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error in receive loop");
                await Task.Delay(5000, ct);
            }
        }

        await receiver.DisposeAsync();
        _logger.LogInformation("JobEventProcessor stopped. received={R} completed={C} failed={F}",
            _received, _completed, _failed);
    }

    private async Task ProcessAsync(ServiceBusReceivedMessage msg, CancellationToken ct)
    {
        _logger.LogDebug("Deserializing body type={ContentType} encoding={Encoding}",
            msg.ContentType, msg.Subject);

        var evt = JobEventMessage.FromMessageBody(msg.Body);
        if (evt is null)
        {
            _logger.LogError("Deserialization returned null for message {Id}. Raw body: {Body}",
                msg.MessageId, msg.Body.ToString()[..Math.Min(500, msg.Body.ToMemory().Length)]);
            // Complete it so it doesn't keep failing — log and discard
            return;
        }

        _logger.LogDebug("Event: jobId={JobId} type={Type} dataLen={Len}",
            evt.JobId, evt.EventType, evt.Data?.Length ?? 0);

        // Scheduler request — task-scoped, no job/event-log row to write.
        if (evt.EventType == "task.schedule")
        {
            await HandleTaskScheduleAsync(evt, ct);
            return;
        }

        // A Service Bus message carries only a job id. Resolve which tenant owns it before touching
        // anything scoped — an event for an unknown job is dropped rather than written unscoped.
        var accessScope = await _systemScopes.ForJobAsync(evt.JobId);
        if (accessScope is null)
        {
            _logger.LogWarning(
                "Event {Type} for unknown job {JobId} — no tenant to scope it to, discarding",
                evt.EventType, evt.JobId);
            return;
        }

        using var scope = _scopeFactory.CreateScope();
        var jobs = scope.ServiceProvider.GetRequiredService<JobRepository>();
        var events = scope.ServiceProvider.GetRequiredService<JobEventRepository>();

        var appended = await events.TryAppendAsync(accessScope, new JobEvent
        {
            JobId = evt.JobId,
            EventType = evt.EventType,
            Data = evt.Data ?? "{}",
            CreatedAt = DateTime.UtcNow
        }, msg.MessageId);

        if (!appended)
        {
            _logger.LogDebug(
                "Duplicate Service Bus message {MessageId} for job {JobId} event {Type} — skipping append",
                msg.MessageId, evt.JobId, evt.EventType);
        }

        if (IsPrPipelineEvent(evt.EventType))
        {
            await HandlePrPipelineEventAsync(scope, accessScope, evt, ct);
            return;
        }

        if (evt.EventType == "worker.started" || evt.EventType == "assistant_message")
        {
            await TryUpdateJobModelAsync(accessScope, evt, jobs);
            if (evt.EventType == "worker.started") return;
        }

        if (evt.EventType == "message_end")
        {
            await TryUpdateJobModelAsync(accessScope, evt, jobs);
            await TryAccumulateUsageAsync(accessScope, evt, jobs);
        }

        // Lifecycle handling — only terminal events from worker process exit
        if (evt.EventType == "job.cancelled")
        {
            // Idempotent cancellation: set job Cancelled, sync linked task (if any),
            // and delete sandbox (if ContainerId present).
            var cancelJob = await jobs.GetByIdAsync(accessScope, evt.JobId);
            if (cancelJob is null) return;

            if (cancelJob.Status is not JobStatuses.Cancelled)
            {
                cancelJob.Status = JobStatuses.Cancelled;
                cancelJob.CompletedAt = DateTime.UtcNow;
                await jobs.UpdateAsync(accessScope, cancelJob);
            }

            if (!string.IsNullOrEmpty(cancelJob.TaskId))
                await TaskLifecycle.SyncFromJobAsync(scope.ServiceProvider.GetRequiredService<TaskRepository>(), cancelJob, _publisher);

            await TryDeleteSandboxAsync(scope, cancelJob, ct);
            return;
        }

        if (!IsTerminalLifecycleEvent(evt.EventType))
        {
            if (evt.EventType == "agent_end")
            {
                var idleJob = await jobs.GetByIdAsync(accessScope, evt.JobId);
                if (idleJob is not null && idleJob.Status == JobStatuses.Running)
                {
                    var needsHuman = JobLifecycle.ParseAgentEndNeedsHuman(evt.Data);
                    idleJob.Status = JobLifecycle.StatusAfterAgentEnd(needsHuman);
                    await jobs.UpdateAsync(accessScope, idleJob);
                    _logger.LogInformation(
                        "Job {JobId} → {Status} (agent turn complete, needsHuman={NeedsHuman})",
                        evt.JobId, idleJob.Status, needsHuman);
                }
            }
            else if (evt.EventType == "extension_ui_request")
            {
                if (IsBlockingExtensionUiRequest(evt.Data))
                {
                    var hitlJob = await jobs.GetByIdAsync(accessScope, evt.JobId);
                    if (hitlJob is not null && hitlJob.Status == JobStatuses.Running)
                    {
                        hitlJob.Status = JobStatuses.WaitingHuman;
                        await jobs.UpdateAsync(accessScope, hitlJob);
                        _logger.LogInformation("Job {JobId} → WaitingHuman (HITL dialog)", evt.JobId);
                    }
                }
            }
            else if (evt.EventType is "worker.follow_up" or "worker.hitl_respond")
            {
                var activeJob = await jobs.GetByIdAsync(accessScope, evt.JobId);
                if (activeJob is not null && activeJob.Status is JobStatuses.Paused or JobStatuses.WaitingHuman)
                {
                    activeJob.Status = JobStatuses.Running;
                    await jobs.UpdateAsync(accessScope, activeJob);
                    _logger.LogInformation("Job {JobId} → Running ({Event})", evt.JobId, evt.EventType);
                }
            }
            else if (evt.EventType == "git.branch-pushed")
            {
                await TryUpdateJobGitAsync(accessScope, evt, jobs);
            }
            else if (evt.EventType == "job.handoff")
            {
                await TryApplyJobHandoffAsync(accessScope, evt, jobs);
            }
            return;
        }

        _logger.LogInformation("Lifecycle event: {Type} for job {JobId}", evt.EventType, evt.JobId);

        var job = await jobs.GetByIdAsync(accessScope, evt.JobId);
        if (job is null)
        {
            _logger.LogWarning("Job {JobId} not found in DB for lifecycle update", evt.JobId);
            return;
        }
        if (job.Status is JobStatuses.Completed or JobStatuses.Failed or JobStatuses.Cancelled)
        {
            if (!appended)
            {
                _logger.LogInformation(
                    "Redelivered {EventType} for job {JobId} (already {Status}) — running idempotent follow-ups",
                    evt.EventType, evt.JobId, job.Status);
                await RunTerminalFollowUpsAsync(scope, job, evt, ct);
            }
            else
            {
                _logger.LogDebug(
                    "Job {JobId} already in terminal state {Status}, skipping lifecycle",
                    evt.JobId, job.Status);
            }
            return;
        }

        if (evt.EventType == "worker.completed")
        {
            var (status, errorMessage) = JobLifecycle.ResolveTerminalStatusFromWorkerCompleted(evt.Data);
            job.Status = status;
            job.ErrorMessage = errorMessage;
            job.CompletedAt = DateTime.UtcNow;
            JobLifecycle.ApplyHandoff(job, evt.Data);
            _logger.LogInformation("Job {JobId} → {Status} (worker.completed)", evt.JobId, job.Status);
        }
        else // worker_error / worker.error
        {
            using var errDoc = JsonDocument.Parse(evt.Data ?? "{}");
            var errMsg = errDoc.RootElement.TryGetProperty("error", out var e) ? e.GetString() : "Worker error";
            job.Status = JobStatuses.Failed;
            job.ErrorMessage = errMsg;
            job.CompletedAt = DateTime.UtcNow;
            _logger.LogError("Job {JobId} → Failed ({EventType}): {Error}", evt.JobId, evt.EventType, errMsg);
        }

        if (evt.EventType == "worker.completed")
        {
            await jobs.CompleteWithHandoffAsync(AccessScope.Of(job), job);
            _logger.LogInformation("Job {JobId} update complete ({Status} + handoff)", evt.JobId, job.Status);

            await TryGenerateJobSummaryAsync(scope, job, ct);
        }
        else
        {
            _logger.LogInformation("Updating job {JobId} status to {Status}", evt.JobId, job.Status);
            await jobs.UpdateAsync(AccessScope.Of(job), job);
            _logger.LogInformation("Job {JobId} update complete", evt.JobId);

            if (evt.EventType is "worker_error" or "worker.error")
                await TryGenerateJobSummaryAsync(scope, job, ct);
        }

        if (evt.EventType == "worker.completed" && job.Status == JobStatuses.Completed)
            await TryAutoCreatePullRequestAsync(scope, job, evt.Data, ct);

        await RunTerminalFollowUpsAsync(scope, job, evt, ct);
    }

    private async Task RunTerminalFollowUpsAsync(
        IServiceScope scope, Job job, JobEventMessage evt, CancellationToken ct)
    {
        if (!string.IsNullOrEmpty(job.TaskId))
        {
            await TaskLifecycle.SyncFromJobAsync(
                scope.ServiceProvider.GetRequiredService<TaskRepository>(), job, _publisher);

            if (job.Status is JobStatuses.Failed)
            {
                await scope.ServiceProvider.GetRequiredService<FailureFollowUpService>().MaybeCreateAsync(
                    job,
                    scope.ServiceProvider.GetRequiredService<TaskRepository>(),
                    scope.ServiceProvider.GetRequiredService<JobEventRepository>());
            }
        }

        if (job.Status is JobStatuses.Completed or JobStatuses.Failed or JobStatuses.Cancelled)
            await TryDeleteSandboxAsync(scope, job, ct);
    }

    private async Task HandlePrPipelineEventAsync(IServiceScope scope, AccessScope accessScope, JobEventMessage evt, CancellationToken ct)
    {
        var prHandler = scope.ServiceProvider.GetRequiredService<PrEventHandler>();
        var jobs = scope.ServiceProvider.GetRequiredService<JobRepository>();
        var tasks = scope.ServiceProvider.GetRequiredService<TaskRepository>();
        var events = scope.ServiceProvider.GetRequiredService<JobEventRepository>();

        if (evt.EventType == "pr.status-check")
        {
            await prHandler.HandleStatusCheckAsync(evt.JobId, evt.Data, jobs, tasks, events, ct);
            return;
        }

        var job = await jobs.GetByIdAsync(accessScope, evt.JobId);
        if (job is null) return;

        if (evt.EventType == "pr.merged")
            await prHandler.OnPrMergedAsync(job, jobs, tasks, events, ct);
        else if (evt.EventType == "pr.closed")
            await prHandler.OnPrClosedAsync(job, jobs, tasks, events, ct);
    }

    private async Task TryAutoCreatePullRequestAsync(
        IServiceScope scope, Job job, string? handoffData, CancellationToken ct)
    {
        if (!_prService.ShouldAutoCreate(job, handoffData))
        {
            _logger.LogDebug(
                "Auto PR skipped for job {JobId}: sha={Sha} prUrl={PrUrl} handoffLen={Len}",
                job.Id, job.GitCommitSha ?? "(none)", job.PrUrl ?? "(none)", handoffData?.Length ?? 0);
            return;
        }

        var jobs = scope.ServiceProvider.GetRequiredService<JobRepository>();
        var events = scope.ServiceProvider.GetRequiredService<JobEventRepository>();
        var tasks = scope.ServiceProvider.GetRequiredService<TaskRepository>();

        try
        {
            await _prService.TryAutoCreateAsync(job, jobs, events, tasks, handoffData, ct);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Auto PR creation failed for job {JobId}", job.Id);
        }
    }

    private async Task HandleTaskScheduleAsync(JobEventMessage evt, CancellationToken ct)
    {
        string? taskId = null;
        var approved = false;
        var attempt = 0;
        try
        {
            using var doc = JsonDocument.Parse(evt.Data ?? "{}");
            if (doc.RootElement.TryGetProperty("taskId", out var t)) taskId = t.GetString();
            if (doc.RootElement.TryGetProperty("approved", out var a)) approved = a.GetBoolean();
            if (doc.RootElement.TryGetProperty("attempt", out var n)) attempt = n.GetInt32();
        }
        catch (JsonException ex)
        {
            _logger.LogError(ex, "task.schedule: unparseable data {Data}", evt.Data);
            return;
        }

        if (string.IsNullOrEmpty(taskId))
        {
            _logger.LogError("task.schedule: missing taskId in {Data}", evt.Data);
            return;
        }

        using var scope = _scopeFactory.CreateScope();
        var scheduler = scope.ServiceProvider.GetRequiredService<TaskSchedulerService>();
        var result = await scheduler.TryScheduleAsync(taskId, approved, ct);

        if (result.Decision == ScheduleDecision.Defer)
        {
            var delay = TimeSpan.FromSeconds(_schedulerOptions.RetryDelaySeconds);
            _logger.LogInformation(
                "task.schedule deferred for {TaskId} ({Reason}), retry #{Attempt} in {Delay}s",
                taskId, result.Detail, attempt + 1, delay.TotalSeconds);
            await _publisher.PublishTaskScheduleAsync(
                taskId, result.Detail ?? "capacity", approved, attempt + 1, delay, ct);
        }
    }

    private static bool IsPrPipelineEvent(string eventType) =>
        eventType is "pr.status-check" or "pr.merged" or "pr.closed";

    private static bool IsTerminalLifecycleEvent(string eventType) =>
        eventType is "worker.completed" or "worker_error" or "worker.error" or "job.cancelled";

    private static bool IsBlockingExtensionUiRequest(string? data)
    {
        if (string.IsNullOrEmpty(data)) return false;
        try
        {
            using var doc = JsonDocument.Parse(data);
            var root = doc.RootElement;
            string? method = null;
            if (root.TryGetProperty("method", out var m))
                method = m.GetString();
            else if (root.TryGetProperty("request", out var req) && req.TryGetProperty("type", out var t))
                method = t.GetString();
            return method is "confirm" or "select" or "input" or "editor";
        }
        catch
        {
            return false;
        }
    }

    private static async Task TryUpdateJobGitAsync(AccessScope accessScope, JobEventMessage evt, JobRepository jobs)
    {
        var job = await jobs.GetByIdAsync(accessScope, evt.JobId);
        if (job is null) return;

        JobLifecycle.ApplyGitPush(job, evt.Data);
        await jobs.UpdateGitFieldsAsync(accessScope, job);
    }

    private static async Task TryApplyJobHandoffAsync(AccessScope accessScope, JobEventMessage evt, JobRepository jobs)
    {
        var job = await jobs.GetByIdAsync(accessScope, evt.JobId);
        if (job is null) return;
        if (job.Status is JobStatuses.Completed or JobStatuses.Failed or JobStatuses.Cancelled)
            return;
        if (JobLifecycle.ApplyHandoff(job, evt.Data))
            await jobs.UpdateHandoffFieldsAsync(AccessScope.Of(job), job);
    }

    private static async Task TryUpdateJobModelAsync(AccessScope scope, JobEventMessage evt, JobRepository jobs)
    {
        using var doc = JsonDocument.Parse(evt.Data ?? "{}");
        string? model = null;

        if (evt.EventType == "worker.started" && doc.RootElement.TryGetProperty("model", out var startedModel))
            model = startedModel.GetString();
        else if (evt.EventType == "assistant_message" && doc.RootElement.TryGetProperty("model", out var msgModel))
            model = msgModel.GetString();
        else if (evt.EventType == "message_end"
            && doc.RootElement.TryGetProperty("message", out var msg)
            && msg.TryGetProperty("model", out var endModel))
            model = endModel.GetString();

        if (string.IsNullOrWhiteSpace(model)) return;

        var modelId = model.Contains('/') ? model.Split('/').Last() : model;
        var job = await jobs.GetByIdAsync(scope, evt.JobId);
        if (job is null || job.Model == modelId) return;

        job.Model = modelId;
        await jobs.UpdateAsync(AccessScope.Of(job), job);
    }

    /// <summary>Reads message.usage from a "message_end" event and accumulates it onto the job's running totals.</summary>
    private static async Task TryAccumulateUsageAsync(AccessScope scope, JobEventMessage evt, JobRepository jobs)
    {
        try
        {
            using var doc = JsonDocument.Parse(evt.Data ?? "{}");
            if (!doc.RootElement.TryGetProperty("message", out var msg)) return;
            if (!msg.TryGetProperty("usage", out var usage) || usage.ValueKind != JsonValueKind.Object) return;

            long Read(string name) =>
                usage.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetInt64() : 0;

            var inputTokens = Read("inputTokens");
            var outputTokens = Read("outputTokens");
            var cacheReadTokens = Read("cacheReadTokens");
            var cacheWriteTokens = Read("cacheWriteTokens");
            if (inputTokens == 0 && outputTokens == 0 && cacheReadTokens == 0 && cacheWriteTokens == 0) return;

            await jobs.IncrementUsageAsync(scope, evt.JobId, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens);
        }
        catch (JsonException)
        {
            // Malformed usage payload — skip accumulation rather than failing the whole event.
        }
    }

    private async Task TryDeleteSandboxAsync(IServiceScope scope, Job job, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(job.ContainerId)) return;

        var sandbox = scope.ServiceProvider.GetService<ISandboxService>();
        if (sandbox is null) return;

        try
        {
            await sandbox.DeleteAsync(job.ContainerId, ct);
            _logger.LogInformation("Deleted sandbox {SandboxId} for job {JobId}", job.ContainerId, job.Id);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to delete sandbox {SandboxId} for job {JobId}", job.ContainerId, job.Id);
        }
    }

    private async Task TryGenerateJobSummaryAsync(IServiceScope scope, Job job, CancellationToken ct)
    {
        try
        {
            var summarizer = scope.ServiceProvider.GetRequiredService<JobSummarizer>();
            var summary = await summarizer.SummarizeJobAsync(job, ct);

            if (!string.IsNullOrEmpty(summary))
            {
                job.ResultSummary = summary;
                var jobs = scope.ServiceProvider.GetRequiredService<JobRepository>();
                await jobs.UpdateAsync(AccessScope.Of(job), job);
                _logger.LogInformation("Job {JobId} summary generated: {Summary}", job.Id, summary);
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to generate summary for job {JobId}", job.Id);
        }
    }
}
