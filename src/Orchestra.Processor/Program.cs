using System.Text.Json;
using Azure.Identity;
using Azure.Messaging.ServiceBus;
using Azure.Extensions.AspNetCore.Configuration.Secrets;
using Orchestra.Shared.Data;
using Orchestra.Shared.Messaging;
using Orchestra.Shared.Models;
using Orchestra.Shared.Services;

var builder = Host.CreateApplicationBuilder(args);

// Azure Key Vault (git credentials for auto PR creation)
var kvUri = builder.Configuration.GetConnectionString("keyvault")
    ?? builder.Configuration["KeyVault:Uri"]
    ?? Environment.GetEnvironmentVariable("KEYVAULT_URI");
if (!string.IsNullOrEmpty(kvUri))
    builder.Configuration.AddAzureKeyVault(new Uri(kvUri), new DefaultAzureCredential());

builder.AddServiceDefaults();

// Map FOUNDRY_* environment variables to config (FOUNDRY_RESOURCE_ID → Foundry:ResourceId, etc.)
foreach (var kvp in Environment.GetEnvironmentVariables().Cast<System.Collections.DictionaryEntry>())
{
    var key = kvp.Key as string;
    var val = kvp.Value as string;
    if (!string.IsNullOrEmpty(key) && !string.IsNullOrEmpty(val) && key.StartsWith("FOUNDRY_"))
    {
        var configKey = "Foundry:" + string.Join("", key[8..].Split('_').Select(s =>
            char.ToUpper(s[0]) + s[1..].ToLower()));
        builder.Configuration[configKey] = val;
    }
}

// Increase log verbosity for diagnostics
builder.Logging.SetMinimumLevel(LogLevel.Debug);

// Database: SQL Server required (Aspire Docker container locally, connection string in Azure)
var connStr = DatabaseConnection.RequireConnectionString(builder.Configuration);

DataServiceExtensions.RegisterDapperTypeHandlers();
builder.Services.AddSingleton<IDbConnectionFactory>(new DbConnectionFactory(connStr));
builder.Services.AddScoped<JobRepository>();
builder.Services.AddScoped<JobEventRepository>();
builder.Services.AddScoped<TaskRepository>();
builder.Services.AddScoped<ProjectRepository>();
builder.Services.AddScoped<JobSummarizer>();
builder.Services.AddScoped<AiSummaryGenerator>();
builder.Services.AddSingleton<CredentialService>();
builder.Services.AddHttpClient();
builder.Services.AddSingleton<RepoBranchResolver>();
builder.Services.AddScoped<JobProjectService>();
builder.Services.AddSingleton<PullRequestService>();
builder.Services.AddSingleton(sp => new JobEventPublisher(sp.GetRequiredService<ServiceBusClient>()));
builder.Services.AddSingleton<PrEventHandler>();
builder.Services.AddSingleton<JobPullRequestService>();

// Service Bus
var sbConn = builder.Configuration.GetConnectionString("messaging");
var logger = LoggerFactory.Create(b => b.AddConsole().SetMinimumLevel(LogLevel.Debug)).CreateLogger("Startup");
logger.LogInformation("Processor starting. SB connection present: {HasSb}, SQL: {HasSql}",
    !string.IsNullOrEmpty(sbConn), !string.IsNullOrEmpty(connStr));
logger.LogDebug("SB endpoint: {Endpoint}", sbConn?.Split(';')[0] ?? "none");
logger.LogDebug("SQL host: {Host}", connStr.Split(';').FirstOrDefault(s => s.StartsWith("Server=")) ?? connStr[..Math.Min(50, connStr.Length)]);

if (!string.IsNullOrEmpty(sbConn))
{
    builder.AddAzureServiceBusClient("messaging");
    builder.Services.AddHostedService<JobEventProcessor>();
}

if (builder.Configuration["Sandbox:Provider"] == "aca" ||
    (!string.IsNullOrEmpty(builder.Configuration["Sandbox:Group"]) &&
     builder.Configuration["Sandbox:Provider"] != "docker"))
    builder.Services.AddSingleton<ISandboxService, AcaSandboxService>();
else
{
    logger.LogWarning("Processor: No Service Bus connection string — disabled");
}

var host = builder.Build();
host.Run();

public class JobEventProcessor : BackgroundService
{
    private readonly ILogger<JobEventProcessor> _logger;
    private readonly ServiceBusClient _sbClient;
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly JobPullRequestService _prService;
    private long _received = 0;
    private long _completed = 0;
    private long _failed = 0;

    public JobEventProcessor(
        ILogger<JobEventProcessor> logger,
        ServiceBusClient sbClient,
        IServiceScopeFactory scopeFactory,
        JobPullRequestService prService)
    {
        _logger = logger;
        _sbClient = sbClient;
        _scopeFactory = scopeFactory;
        _prService = prService;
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

        using var scope = _scopeFactory.CreateScope();
        var jobs = scope.ServiceProvider.GetRequiredService<JobRepository>();
        var events = scope.ServiceProvider.GetRequiredService<JobEventRepository>();

        var appended = await events.TryAppendAsync(new JobEvent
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
            await HandlePrPipelineEventAsync(scope, evt, ct);
            return;
        }

        if (evt.EventType == "worker.started" || evt.EventType == "assistant_message")
        {
            await TryUpdateJobModelAsync(evt, jobs);
            if (evt.EventType == "worker.started") return;
        }

        // Lifecycle handling — only terminal events from worker process exit
        if (evt.EventType == "job.cancelled")
        {
            // Idempotent cancellation: set job Cancelled, sync linked task (if any),
            // and delete sandbox (if ContainerId present).
            var cancelJob = await jobs.GetByIdAsync(evt.JobId);
            if (cancelJob is null) return;

            if (cancelJob.Status is not JobStatuses.Cancelled)
            {
                cancelJob.Status = JobStatuses.Cancelled;
                cancelJob.CompletedAt = DateTime.UtcNow;
                await jobs.UpdateAsync(cancelJob);
            }

            if (!string.IsNullOrEmpty(cancelJob.TaskId))
                await TaskLifecycle.SyncFromJobAsync(scope.ServiceProvider.GetRequiredService<TaskRepository>(), cancelJob);

            await TryDeleteSandboxAsync(scope, cancelJob, ct);
            return;
        }

        if (!IsTerminalLifecycleEvent(evt.EventType))
        {
            if (evt.EventType == "agent_end")
            {
                var idleJob = await jobs.GetByIdAsync(evt.JobId);
                if (idleJob is not null && idleJob.Status == JobStatuses.Running)
                {
                    var needsHuman = JobLifecycle.ParseAgentEndNeedsHuman(evt.Data);
                    idleJob.Status = JobLifecycle.StatusAfterAgentEnd(needsHuman);
                    await jobs.UpdateAsync(idleJob);
                    _logger.LogInformation(
                        "Job {JobId} → {Status} (agent turn complete, needsHuman={NeedsHuman})",
                        evt.JobId, idleJob.Status, needsHuman);
                }
            }
            else if (evt.EventType == "extension_ui_request")
            {
                if (IsBlockingExtensionUiRequest(evt.Data))
                {
                    var hitlJob = await jobs.GetByIdAsync(evt.JobId);
                    if (hitlJob is not null && hitlJob.Status == JobStatuses.Running)
                    {
                        hitlJob.Status = JobStatuses.WaitingHuman;
                        await jobs.UpdateAsync(hitlJob);
                        _logger.LogInformation("Job {JobId} → WaitingHuman (HITL dialog)", evt.JobId);
                    }
                }
            }
            else if (evt.EventType is "worker.follow_up" or "worker.hitl_respond")
            {
                var activeJob = await jobs.GetByIdAsync(evt.JobId);
                if (activeJob is not null && activeJob.Status is JobStatuses.Paused or JobStatuses.WaitingHuman)
                {
                    activeJob.Status = JobStatuses.Running;
                    await jobs.UpdateAsync(activeJob);
                    _logger.LogInformation("Job {JobId} → Running ({Event})", evt.JobId, evt.EventType);
                }
            }
            else if (evt.EventType == "git.branch-pushed")
            {
                await TryUpdateJobGitAsync(evt, jobs);
            }
            else if (evt.EventType == "job.handoff")
            {
                await TryApplyJobHandoffAsync(evt, jobs);
            }
            return;
        }

        _logger.LogInformation("Lifecycle event: {Type} for job {JobId}", evt.EventType, evt.JobId);

        var job = await jobs.GetByIdAsync(evt.JobId);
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
        else if (evt.EventType is "worker_error" or "worker.error")
        {
            using var errDoc = JsonDocument.Parse(evt.Data ?? "{}");
            var errMsg = errDoc.RootElement.TryGetProperty("error", out var e) ? e.GetString() : "Worker error";
            job.Status = JobStatuses.Failed;
            job.ErrorMessage = errMsg;
            job.CompletedAt = DateTime.UtcNow;
            _logger.LogError("Job {JobId} → Failed ({EventType}): {Error}", evt.JobId, evt.EventType, errMsg);
        }
        else // shim_event
        {
            using var dataDoc = JsonDocument.Parse(evt.Data ?? "{}");
            var shimEvt = dataDoc.RootElement.TryGetProperty("event", out var e) ? e.GetString() : null;
            if (shimEvt != "pi_exit") return;
            var code = dataDoc.RootElement.TryGetProperty("code", out var c) ? c.GetInt32() : -1;
            job.Status = code == 0 ? JobStatuses.Completed : JobStatuses.Failed;
            job.ErrorMessage = code != 0 ? $"pi exited with code {code}" : null;
            job.CompletedAt = DateTime.UtcNow;
            _logger.LogInformation("Job {JobId} → {Status} (pi_exit code={Code})", evt.JobId, job.Status, code);
        }

        if (evt.EventType == "worker.completed")
        {
            await jobs.CompleteWithHandoffAsync(job);
            _logger.LogInformation("Job {JobId} update complete ({Status} + handoff)", evt.JobId, job.Status);

            await TryGenerateJobSummaryAsync(scope, job, ct);
        }
        else
        {
            _logger.LogInformation("Updating job {JobId} status to {Status}", evt.JobId, job.Status);
            await jobs.UpdateAsync(job);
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
                scope.ServiceProvider.GetRequiredService<TaskRepository>(), job);
        }

        if (job.Status is JobStatuses.Completed or JobStatuses.Failed or JobStatuses.Cancelled)
            await TryDeleteSandboxAsync(scope, job, ct);
    }

    private async Task HandlePrPipelineEventAsync(IServiceScope scope, JobEventMessage evt, CancellationToken ct)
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

        var job = await jobs.GetByIdAsync(evt.JobId);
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

    private static bool IsPrPipelineEvent(string eventType) =>
        eventType is "pr.status-check" or "pr.merged" or "pr.closed";

    private static bool IsTerminalLifecycleEvent(string eventType) =>
        eventType is "shim_event" or "worker.completed" or "worker_error" or "worker.error" or "job.cancelled";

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

    private static async Task TryUpdateJobGitAsync(JobEventMessage evt, JobRepository jobs)
    {
        var job = await jobs.GetByIdAsync(evt.JobId);
        if (job is null) return;

        JobLifecycle.ApplyGitPush(job, evt.Data);
        await jobs.UpdateGitFieldsAsync(job);
    }

    private static async Task TryApplyJobHandoffAsync(JobEventMessage evt, JobRepository jobs)
    {
        var job = await jobs.GetByIdAsync(evt.JobId);
        if (job is null) return;
        if (job.Status is JobStatuses.Completed or JobStatuses.Failed or JobStatuses.Cancelled)
            return;
        if (JobLifecycle.ApplyHandoff(job, evt.Data))
            await jobs.UpdateHandoffFieldsAsync(job);
    }

    private static async Task TryUpdateJobModelAsync(JobEventMessage evt, JobRepository jobs)
    {
        using var doc = JsonDocument.Parse(evt.Data ?? "{}");
        string? model = null;

        if (evt.EventType == "worker.started" && doc.RootElement.TryGetProperty("model", out var startedModel))
            model = startedModel.GetString();
        else if (evt.EventType == "assistant_message" && doc.RootElement.TryGetProperty("model", out var msgModel))
            model = msgModel.GetString();

        if (string.IsNullOrWhiteSpace(model)) return;

        var modelId = model.Contains('/') ? model.Split('/').Last() : model;
        var job = await jobs.GetByIdAsync(evt.JobId);
        if (job is null || job.Model == modelId) return;

        job.Model = modelId;
        await jobs.UpdateAsync(job);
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
                await jobs.UpdateAsync(job);
                _logger.LogInformation("Job {JobId} summary generated: {Summary}", job.Id, summary);
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to generate summary for job {JobId}", job.Id);
        }
    }
}
