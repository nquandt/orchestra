using System.Text.Json;
using Azure.Identity;
using Azure.Messaging.ServiceBus;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Identity.Web;
using Orchestra.Api.Services;
using Orchestra.Data;
using Orchestra.Orchestration.Messaging;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;

var builder = WebApplication.CreateBuilder(args);

// Load .env from solution root (local dev only)
var envFile = Path.GetFullPath(Path.Combine(builder.Environment.ContentRootPath, "..", "..", ".env"));
if (File.Exists(envFile))
{
    foreach (var line in File.ReadAllLines(envFile))
    {
        var trimmed = line.Trim();
        if (string.IsNullOrEmpty(trimmed) || trimmed.StartsWith('#')) continue;
        var eq = trimmed.IndexOf('=');
        if (eq <= 0) continue;
        var key = trimmed[..eq];
        var val = trimmed[(eq + 1)..];
        if (key.StartsWith("FOUNDRY_"))
        {
            var configKey = "Foundry:" + string.Join("", key[8..].Split('_').Select(s =>
                char.ToUpper(s[0]) + s[1..].ToLower()));
            builder.Configuration[configKey] = val;
        }
        // AZURE_AD_TENANT_ID → AzureAd:TenantId, AZURE_AD_CLIENT_ID → AzureAd:ClientId
        if (key.StartsWith("AZURE_AD_"))
        {
            var configKey = "AzureAd:" + string.Join("", key[9..].Split('_').Select(s =>
                char.ToUpper(s[0]) + s[1..].ToLower()));
            builder.Configuration[configKey] = val;
        }
        Environment.SetEnvironmentVariable(key, val);
    }
}

// Azure Key Vault (all secrets become IConfiguration values)
var kvUri = builder.Configuration.GetConnectionString("keyvault")
    ?? builder.Configuration["KeyVault:Uri"]
    ?? Environment.GetEnvironmentVariable("KEYVAULT_URI");
if (!string.IsNullOrEmpty(kvUri))
    builder.Configuration.AddAzureKeyVault(new Uri(kvUri), new DefaultAzureCredential());

builder.AddServiceDefaults();

// --- Authentication & Authorization ---
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddMicrosoftIdentityWebApi(builder.Configuration.GetSection("AzureAd"));

// Accept both api://<clientId> and <clientId> as valid audiences
// (v1 tokens use the clientId directly, v2 tokens use api://<clientId>)
builder.Services.PostConfigure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, options =>
{
    var clientId = builder.Configuration["AzureAd:ClientId"] ?? "";
    options.TokenValidationParameters.ValidAudiences = new[]
    {
        clientId,
        $"api://{clientId}",
    };
    options.TokenValidationParameters.LogValidationExceptions = true;
});

// Allow SSE endpoints to pass the token as ?access_token= query parameter
builder.Services.PostConfigure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme + "_SSE", _ => { });
builder.Services.PostConfigure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, options =>
{
    var existing = options.Events?.OnMessageReceived;
    options.Events ??= new JwtBearerEvents();
    options.Events.OnMessageReceived = async ctx =>
    {
        if (existing != null) await existing(ctx);
        if (string.IsNullOrEmpty(ctx.Token) &&
            ctx.Request.Query.TryGetValue("access_token", out var queryToken))
            ctx.Token = queryToken;
    };
});

// All routes require auth by default; individual endpoints opt out with .AllowAnonymous()
builder.Services.AddAuthorizationBuilder()
    .SetFallbackPolicy(new AuthorizationPolicyBuilder()
        .RequireAuthenticatedUser()
        .Build());

// Database: SQL Server required (Aspire Docker container locally, connection string in Azure).
// Exception: the ADR-14 build-time OpenAPI document generator (Microsoft.Extensions.ApiDescription.Server)
// loads this assembly and constructs the host in-process to inspect endpoint metadata, but never calls
// app.Run() — so no real DB connection is ever opened. Detect that tool (it loads GetDocument.Insider
// into our AppDomain) and use a placeholder connection string instead of failing fast.
var isOpenApiDesignTimeBuild = AppDomain.CurrentDomain.GetAssemblies()
    .Any(a => a.GetName().Name == "GetDocument.Insider");
var connStr = isOpenApiDesignTimeBuild
    ? "Server=.;Database=OrchestraDesignTime;Trusted_Connection=True;Encrypt=False;"
    : DatabaseConnection.RequireConnectionString(builder.Configuration);

DataServiceExtensions.RegisterDapperTypeHandlers();
builder.Services.AddSingleton<IDbConnectionFactory>(new DbConnectionFactory(connStr));
builder.Services.AddScoped<JobRepository>();
builder.Services.AddScoped<JobEventRepository>();
builder.Services.AddScoped<ProjectRepository>();
builder.Services.AddScoped<TaskRepository>();
builder.Services.AddScoped<JobProjectService>();
builder.Services.AddScoped<JobSummarizer>();
builder.Services.AddScoped<AiSummaryGenerator>();

// Sandbox service
if (builder.Configuration["Sandbox:Provider"] == "aca" ||
    (!string.IsNullOrEmpty(builder.Configuration["Sandbox:Group"]) && builder.Configuration["Sandbox:Provider"] != "docker"))
    builder.Services.AddSingleton<ISandboxService, AcaSandboxService>();
else
    builder.Services.AddSingleton<ISandboxService, DockerSandboxService>();

// Service Bus — same Aspire client as Processor (supports connection string + MI formats).
var sbConn = builder.Configuration.GetConnectionString("messaging")
    ?? builder.Configuration["SERVICE_BUS_CONNECTION"];
if (!string.IsNullOrWhiteSpace(sbConn))
    builder.AddAzureServiceBusClient("messaging");

builder.Services.AddSingleton<CredentialService>();
builder.Services.AddHttpClient();
builder.Services.AddSingleton<RepoBranchResolver>();
builder.Services.AddSingleton<PullRequestService>();
builder.Services.AddSingleton(sp => new JobEventPublisher(sp.GetService<ServiceBusClient>()));
builder.Services.AddSingleton<PrEventHandler>();
builder.Services.AddSingleton<JobPullRequestService>();
builder.Services.AddSingleton<JobReconcileService>();
builder.Services.AddSingleton<JobProvisioningService>();

builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
    p.AllowAnyOrigin().AllowAnyMethod().AllowAnyHeader()));

builder.Services.ConfigureHttpJsonOptions(o =>
    o.SerializerOptions.Converters.Add(new System.Text.Json.Serialization.JsonStringEnumConverter()));

// ADR-14: OpenAPI document (build-time generation via Microsoft.Extensions.ApiDescription.Server;
// this also exposes /openapi/v1.json at runtime in dev for interactive exploration).
builder.Services.AddOpenApi();

var app = builder.Build();

if (app.Environment.IsDevelopment())
    app.MapOpenApi();

app.MapDefaultEndpoints();
app.UseCors();
// Static files must be served BEFORE auth middleware
app.UseDefaultFiles();
app.UseStaticFiles();

app.UseAuthentication();
app.UseAuthorization();

// Run DbUp migrations (skipped for the ADR-14 OpenAPI design-time build — see isOpenApiDesignTimeBuild above)
var startupLogger = app.Services.GetRequiredService<ILogger<Program>>();
if (!isOpenApiDesignTimeBuild)
{
    DatabaseMigrator.Migrate(connStr, startupLogger);
    startupLogger.LogInformation("Database migrations complete");
}
var sbClient = app.Services.GetService<ServiceBusClient>();
startupLogger.LogInformation(
    "Service Bus publisher {Status} (lazy PR refresh, steer/cancel)",
    sbClient is null ? "disabled" : "enabled");

// --- Auth config (anonymous — consumed by the SPA and CLI to initialize MSAL) ---
app.MapGet("/api/auth/config", (IConfiguration cfg) => new
{
    tenantId = cfg["AzureAd:TenantId"],
    clientId = cfg["AzureAd:ClientId"],
    scopes = new[] { $"api://{cfg["AzureAd:ClientId"]}/user_impersonation" }
}).AllowAnonymous();

// --- Health ---
app.MapGet("/api/health", () => new { service = "Orchestra.Api", status = "running" }).AllowAnonymous();

// --- Jobs ---
app.MapGet("/api/jobs", async (JobRepository jobs, bool includeArchived = false) =>
    await jobs.ListOrderedAsync(includeArchived: includeArchived))
    .Produces<IEnumerable<Job>>();

app.MapGet("/api/jobs/{id}", async (
    string id,
    JobRepository jobs,
    JobEventRepository jobEvents,
    JobReconcileService reconcile) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();

    await reconcile.TryReconcileAsync(job, await jobEvents.GetByJobIdAsync(id), jobs);
    return Results.Ok(job);
})
    .Produces<Job>()
    .Produces(StatusCodes.Status404NotFound);

app.MapPost("/api/jobs/{id}/reconcile", async (
    string id,
    JobRepository jobs,
    JobEventRepository jobEvents,
    TaskRepository tasks,
    JobReconcileService reconcile,
    JobPullRequestService prService) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();

    var events = await jobEvents.GetByJobIdAsync(id);
    var result = await reconcile.TryReconcileWithAutoPrAsync(
        job, events, jobs, jobEvents, prService, tasks);

    return Results.Ok(new ReconcileResponse(
        result.Reconciled,
        result.Job,
        result.PullRequest?.Url ?? result.Job.PrUrl));
})
    .Produces<ReconcileResponse>()
    .Produces(StatusCodes.Status404NotFound);

app.MapGet("/api/jobs/{id}/event-log", async (string id, JobRepository jobs, JobEventRepository jobEvents) =>
{
    if (await jobs.GetByIdAsync(id) is null) return Results.NotFound();
    var events = await jobEvents.GetByJobIdAsync(id);
    return Results.Ok(events.Select(e => new JobEventLogEntryDto(
        e.Id, e.JobId, e.EventType, e.Data, e.CreatedAt)));
})
    .Produces<IEnumerable<JobEventLogEntryDto>>()
    .Produces(StatusCodes.Status404NotFound);

app.MapGet("/api/jobs/{id}/diagnostics", async (
    string id,
    JobRepository jobs,
    JobEventRepository jobEvents,
    JobReconcileService reconcile) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();

    var allEvents = await jobEvents.GetByJobIdAsync(id);
    await reconcile.TryReconcileAsync(job, allEvents, jobs);

    var events = allEvents;
    var diag = JobDiagnostics.Analyze(job, events);
    return Results.Ok(diag);
});

app.MapPost("/api/jobs", async (
    CreateJobRequest req,
    JobRepository jobs,
    JobProjectService jobProjects,
    JobProvisioningService provisioner,
    TaskRepository tasks) =>
{
    // If a job is created from the UI (i.e. not linked to an existing task), we
    // auto-create a synthetic task so the job is fully attributable.
    // This keeps Task board + job history consistent.
    var syntheticTask = new AgentTask
    {
        Title = req.Title ?? "Ad-hoc job",
        Description = req.Description ?? "",
        ProjectId = string.IsNullOrEmpty(req.ProjectId) ? RootProject.Id : req.ProjectId,
        RoleId = req.RoleId,
        Mode = "auto-continue",
        CreatedBy = "dashboard",
        Status = TaskStatuses.Ready,
    };
    await tasks.CreateAsync(syntheticTask);

    var job = new Job
    {
        TaskId = syntheticTask.Id,
        RepoUrl = req.RepoUrl,
        Branch = RepoBranchResolver.IsDefaultBranch(req.Branch)
            ? OrchestraDefaults.DefaultBranch
            : req.Branch!.Trim(),
        Prompt = req.Prompt,
        Model = req.Model ?? OrchestraDefaults.Model,
        ProjectId = req.ProjectId,
        CredentialName = req.CredentialName,
        Status = JobStatuses.Queued,
    };
    await jobs.CreateAsync(job);

    // Backfill task linkage and mark as assigned.
    syntheticTask.AssignedJobId = job.Id;
    syntheticTask.Status = TaskStatuses.Assigned;
    syntheticTask.StartedAt ??= DateTime.UtcNow;
    await tasks.UpdateAsync(syntheticTask);
    await jobProjects.EnsureProjectForJobAsync(job);
    try
    {
        await jobProjects.ResolveJobBranchAsync(job, req.Branch);
    }
    catch (InvalidOperationException ex)
    {
        job.Status = JobStatuses.Failed;
        job.ErrorMessage = ex.Message;
        job.CompletedAt = DateTime.UtcNow;
        await jobs.UpdateAsync(job);
        return Results.BadRequest(new { error = ex.Message, jobId = job.Id });
    }

    // Emit synthetic job.created event
    var eventsRepo = app.Services.GetRequiredService<IServiceScopeFactory>();
    _ = Task.Run(async () =>
    {
        using var s = eventsRepo.CreateScope();
        await s.ServiceProvider.GetRequiredService<JobEventRepository>().AppendAsync(new Orchestra.Domain.Models.JobEvent
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            JobId = job.Id,
            EventType = "job.created",
            Data = System.Text.Json.JsonSerializer.Serialize(new { jobId = job.Id, repoUrl = job.RepoUrl, prompt = job.Prompt[..Math.Min(100, job.Prompt.Length)] }),
            CreatedAt = DateTime.UtcNow
        });
    });

    provisioner.StartProvisioning(job.Id);

    return Results.Created($"/api/jobs/{job.Id}", new CreatedJobResponse(job, syntheticTask));
})
    .Produces<CreatedJobResponse>(StatusCodes.Status201Created)
    .Produces<ErrorResponse>(StatusCodes.Status400BadRequest);

app.MapDelete("/api/jobs/{id}", async (
    string id,
    JobRepository jobs,
    ISandboxService sandbox,
    JobEventPublisher eventPublisher,
    [FromServices] Azure.Messaging.ServiceBus.ServiceBusClient? sbClient) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();

    // Route cancellation through Processor via job-events so DB task sync + sandbox cleanup
    // happen in one place (consistent with worker-terminal paths).

    // Best-effort fast worker stop: send cancel command when job is accepting input.
    var shouldSendCancelCommand = job.Status is JobStatuses.Running or JobStatuses.Paused or JobStatuses.WaitingHuman;
    if (shouldSendCancelCommand && sbClient is not null)
    {
        try
        {
            var sender = sbClient.CreateSender("job-commands");
            await sender.SendMessagesAsync([
                new ServiceBusMessage(JsonSerializer.Serialize(new { type = "cancel" }))
                {
                    ApplicationProperties = { ["jobId"] = id }
                }
            ]);
            await sender.CloseAsync();
        }
        catch { /* best-effort only */ }
    }

    await eventPublisher.PublishAsync(
        jobId: job.Id,
        eventType: "job.cancelled",
        data: new { jobId = job.Id },
        ct: default);

    return Results.Ok(job);
});

app.MapPost("/api/jobs/{id}/archive", async (string id, JobRepository jobs) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();

    if (job.Status is not (JobStatuses.Completed or JobStatuses.Failed or JobStatuses.Cancelled))
        return Results.BadRequest(new { error = "Only completed, failed, or cancelled jobs can be archived." });

    if (!job.IsArchived)
    {
        job.IsArchived = true;
        await jobs.SetArchivedAsync(id, true);
    }

    return Results.Ok(job);
});

// --- Regenerate Summary for a completed job ---
app.MapPost("/api/jobs/{id}/regenerate-summary", async (
    string id,
    JobRepository jobs,
    JobEventRepository events,
    JobSummarizer summarizer,
    ILogger<Program> logger) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job == null)
        return Results.NotFound();

    if (job.Status is not (JobStatuses.Completed or JobStatuses.Failed or JobStatuses.Cancelled))
        return Results.BadRequest(new { error = "Only completed, failed, or cancelled jobs can have summaries regenerated." });

    try
    {
        var summary = await summarizer.SummarizeJobAsync(job);
        if (!string.IsNullOrEmpty(summary))
        {
            job.ResultSummary = summary;
            await jobs.UpdateAsync(job);
            logger.LogInformation("Job {JobId} summary regenerated: {Summary}", id, summary);
            return Results.Ok(new { resultSummary = summary });
        }

        return Results.Ok(new { resultSummary = "(no events to summarize)" });
    }
    catch (Exception ex)
    {
        logger.LogError(ex, "Failed to regenerate summary for job {JobId}", id);
        return Results.StatusCode(500);
    }
});
app.MapGet("/api/jobs/{id}/events", async (
    string id,
    string? since,
    JobRepository jobs,
    JobEventRepository events,
    HttpContext ctx) =>
{
    ctx.Response.ContentType = "text/event-stream";
    ctx.Response.Headers.CacheControl = "no-cache";
    ctx.Response.Headers.Connection = "keep-alive";

    var ct = ctx.RequestAborted;
    // SSE only delivers NEW events. Client must call GET /api/events first for history.
    // ?since=<lastEventId> lets client resume from a specific point.
    // With no since param: start from the most recent event ID (new events only)
    string? lastId = since;
    if (lastId == null)
    {
        // Start from latest event so we only push new ones
        var latest = await events.GetByJobIdAsync(id, null);
        lastId = latest.LastOrDefault()?.Id;
    }
    var noNewEventsSince = DateTime.UtcNow;

    try
    {
        while (!ct.IsCancellationRequested)
        {
            var newEvents = await events.GetByJobIdAsync(id, lastId);
            foreach (var evt in newEvents)
            {
                // Inject eventType as "type" field if not already present
                // This ensures the frontend assembler can always switch on event.type
                string data;
                if (evt.Data.Contains("\"type\":"))
                {
                    data = evt.Data;
                }
                else
                {
                    var typeJson = $"\"type\":\"{evt.EventType}\"";
                    data = evt.Data.Length > 1 && evt.Data.StartsWith("{")
                        ? $"{{{typeJson},{evt.Data[1..]}"
                        : $"{{{typeJson}}}";
                }
                await ctx.Response.WriteAsync($"data: {data}", ct);
                await ctx.Response.WriteAsync($"\nid: {evt.Id}\n\n", ct);
                await ctx.Response.Body.FlushAsync(ct);
                lastId = evt.Id;
                noNewEventsSince = DateTime.UtcNow;
            }

            var job = await jobs.GetByIdAsync(id);
            if (job is null)
            {
                await ctx.Response.WriteAsync("data: {\"type\":\"error\",\"message\":\"job not found\"}\n\n", ct);
                await ctx.Response.Body.FlushAsync(ct);
                break;
            }

            var isTerminal = job.Status is JobStatuses.Completed or JobStatuses.Failed or JobStatuses.Cancelled;
            if (isTerminal && (DateTime.UtcNow - noNewEventsSince).TotalSeconds >= 2)
            {
                // Send a terminal signal so the client knows to stop reconnecting
                await ctx.Response.WriteAsync(
                    $"data: {{\"type\":\"stream_end\",\"jobStatus\":\"{job.Status}\"}}"
                    + "\n\n", ct);
                await ctx.Response.Body.FlushAsync(ct);
                break;
            }

            await Task.Delay(500, ct);
        }
    }
    catch (OperationCanceledException) { }
});

// --- HITL + job commands (steer, follow-up, extension UI responses) ---
app.MapPost("/api/jobs/{id}/hitl/respond", async (
    string id,
    HitlResponse req,
    [FromServices] ServiceBusClient? sbClient,
    JobRepository jobs) =>
    await SendJobCommandAsync(id, new { type = "hitl_response", payload = req.Payload }, sbClient, jobs, "hitl_response"));

app.MapPost("/api/jobs/{id}/follow-up", async (
    string id,
    SteerRequest req,
    [FromServices] ServiceBusClient? sbClient,
    JobRepository jobs) =>
    await SendJobCommandAsync(id, new { type = "follow_up", text = req.Text }, sbClient, jobs, "follow_up"));

app.MapPost("/api/jobs/{id}/pr", async (
    string id,
    CreatePrRequest? req,
    JobRepository jobs,
    JobEventRepository jobEvents,
    TaskRepository tasks,
    JobPullRequestService prService,
    JobReconcileService reconcile,
    ILogger<Program> logger) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();

    if (!string.IsNullOrEmpty(job.PrUrl))
        return Results.Ok(new CreatePrResponse(job.PrUrl, null, null, true));

    if (job.Status is JobStatuses.Queued or JobStatuses.Provisioning or JobStatuses.Running)
    {
        var events = await jobEvents.GetByJobIdAsync(id);
        var healed = await reconcile.TryReconcileAsync(job, events, jobs);
        if (!healed.Reconciled && job.Status is JobStatuses.Queued or JobStatuses.Provisioning or JobStatuses.Running)
            return Results.BadRequest(new ErrorResponse($"Job is still running (status={job.Status})"));
    }

    try
    {
        var result = await prService.TryCreateAsync(
            job, jobs, jobEvents, tasks, req?.Title, req?.Description);
        if (result is null)
            return Results.BadRequest(new ErrorResponse("No commits were pushed for this job — nothing to open a PR from. Check worker git push logs."));

        return Results.Ok(new CreatePrResponse(result.Url, result.PrId, result.Provider, false));
    }
    catch (Exception ex)
    {
        logger.LogError(ex, "Failed to create PR for job {JobId}", id);
        return Results.Problem(detail: ex.Message, title: "Pull request creation failed");
    }
})
    .Produces<CreatePrResponse>()
    .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
    .Produces(StatusCodes.Status404NotFound);

// --- Steer running job (publishes to job-commands Service Bus queue) ---
app.MapPost("/api/jobs/{id}/steer", async (
    string id,
    SteerRequest req,
    [FromServices] ServiceBusClient? sbClient,
    JobRepository jobs) =>
    await SendJobCommandAsync(id, new { type = "steer", text = req.Text }, sbClient, jobs, "steer"));
app.MapGet("/api/projects", async (ProjectRepository projects) =>
    await projects.ListAsync())
    .Produces<IEnumerable<Project>>();

app.MapGet("/api/repos/default-branch", async (
    string repoUrl,
    JobProjectService jobProjects,
    string? projectId = null,
    string? credentialName = null) =>
{
    if (string.IsNullOrWhiteSpace(repoUrl))
        return Results.BadRequest(new ErrorResponse("repoUrl is required"));

    try
    {
        var result = await jobProjects.ResolveDefaultBranchAsync(repoUrl, projectId, credentialName);
        return Results.Ok(new DefaultBranchResponse(result.Branch, result.Source));
    }
    catch (InvalidOperationException ex)
    {
        return Results.BadRequest(new ErrorResponse(ex.Message));
    }
})
    .Produces<DefaultBranchResponse>()
    .Produces<ErrorResponse>(StatusCodes.Status400BadRequest);

app.MapPost("/api/projects", async (CreateProjectRequest req, ProjectRepository projects) =>
{
    var project = new Project
    {
        Name = req.Name,
        RepoUrl = req.RepoUrl,
        Branch = req.Branch ?? OrchestraDefaults.DefaultBranch,
        DefaultModel = req.DefaultModel ?? OrchestraDefaults.Model,
    };
    await projects.CreateAsync(project);
    return Results.Created($"/api/projects/{project.Id}", project);
})
    .Produces<Project>(StatusCodes.Status201Created);

// --- Models ---
// --- Models (dynamic from Foundry) ---
app.MapGet("/api/models", async (IConfiguration cfg) =>
{
    var resourceId = cfg["Foundry:ResourceId"];
    var projectId = cfg["Foundry:ProjectId"];
    var apiKey = cfg["foundry-api-key"];

    if (string.IsNullOrEmpty(resourceId) || string.IsNullOrEmpty(apiKey))
        return Results.Ok(Array.Empty<object>());

    try
    {
        using var http = new HttpClient();
        http.DefaultRequestHeaders.Add("api-key", apiKey);
        var url = $"https://{resourceId}.services.ai.azure.com/api/projects/{projectId}/deployments?api-version=v1";
        var resp = await http.GetFromJsonAsync<JsonElement>(url);
        var deployments = resp.GetProperty("value").EnumerateArray()
            .Select(d => new
            {
                id = d.GetProperty("name").GetString(),
                name = d.TryGetProperty("modelName", out var mn) ? mn.GetString() : d.GetProperty("name").GetString(),
                provider = d.TryGetProperty("modelPublisher", out var mp) ? mp.GetString() : "OpenAI",
            })
            .OrderBy(d => d.id == OrchestraDefaults.Model ? 0 : 1)
            .ThenBy(d => d.id)
            .ToArray();
        return Results.Ok(deployments);
    }
    catch (Exception ex)
    {
        app.Logger.LogWarning(ex, "Failed to fetch models from Foundry");
        return Results.Ok(Array.Empty<object>());
    }
});

// --- Credentials ---
app.MapGet("/api/credentials", async (CredentialService creds) =>
    (await creds.ListCredentialsAsync()).Select(c => new { c.Name, c.Type }));

app.MapPost("/api/credentials", () =>
    Results.BadRequest(new { error = "Credentials are managed via Azure Key Vault. Use: az keyvault secret set" }));

// --- Tasks ---
app.MapPost("/api/tasks", async (CreateTaskRequest req, TaskRepository tasks, ProjectRepository projects, JobRepository jobs) =>
{
    var projectId = RootProject.Resolve(req.ProjectId);
    if (!RootProject.IsRoot(projectId))
    {
        var project = await projects.GetByIdAsync(projectId);
        if (project is null)
            return Results.BadRequest(new ErrorResponse($"Project not found: {projectId}"));
    }

    var task = new AgentTask
    {
        Title = req.Title,
        Description = req.Description ?? string.Empty,
        ProjectId = projectId,
        ParentId = req.ParentId,
        RoleId = req.RoleId,
        Mode = req.Mode ?? "wait-for-human",
        DependencyIds = req.DependencyIds != null ? string.Join(",", req.DependencyIds) : null,
        DependencyRule = req.DependencyRule ?? "all",
        Priority = req.Priority ?? 100,
        CreatedBy = string.IsNullOrEmpty(req.CreatedBy) ? "dashboard" : req.CreatedBy,
        Status = (req.DependencyIds == null || req.DependencyIds.Length == 0)
            ? TaskStatuses.Ready
            : TaskStatuses.Pending,
    };
    await tasks.CreateAsync(task);
    Job? sourceJob = null;
    var createdByJobId = ParseAgentJobId(task.CreatedBy);
    if (createdByJobId is not null)
        sourceJob = await jobs.GetByIdAsync(createdByJobId);
    return Results.Created($"/api/tasks/{task.Id}", ToTaskDto(task, sourceJob));
})
    .Produces<TaskDto>(StatusCodes.Status201Created)
    .Produces<ErrorResponse>(StatusCodes.Status400BadRequest);

app.MapGet("/api/tasks", async (
    TaskRepository tasks,
    JobRepository jobs,
    string? projectId, string? status, string? roleId, string? parentId) =>
{
    var list = (await tasks.ListAsync(projectId, status, roleId, parentId)).ToList();

    var jobIds = list
        .SelectMany(t => new[] { ParseAgentJobId(t.CreatedBy), t.AssignedJobId })
        .Where(id => id is not null)
        .Cast<string>()
        .Distinct();
    var jobMap = await jobs.GetByIdsAsync(jobIds);
    return Results.Ok(list.Select(t =>
    {
        jobMap.TryGetValue(ParseAgentJobId(t.CreatedBy) ?? "", out var sourceJob);
        jobMap.TryGetValue(t.AssignedJobId ?? "", out var assignedJob);
        return ToTaskDto(t, sourceJob, assignedJob: assignedJob);
    }));
})
    .Produces<IEnumerable<TaskDto>>();

app.MapPost("/api/tasks/refresh-pr", async (
    TaskRepository tasks,
    JobRepository jobs,
    JobEventPublisher eventPublisher,
    string? projectId, string? status, string? roleId, string? parentId) =>
{
    if (!eventPublisher.IsConfigured)
        return Results.Problem("Service Bus not configured — cannot enqueue PR status checks.");

    var list = (await tasks.ListAsync(projectId, status, roleId, parentId)).ToList();
    var enqueued = await TaskPrRefreshService.EnqueueStatusChecksAsync(list, jobs, eventPublisher);
    return Results.Accepted(value: new { enqueued });
});

app.MapGet("/api/tasks/{id}", async (
    string id,
    TaskRepository tasks,
    JobRepository jobs) =>
{
    var task = await tasks.GetByIdAsync(id);
    if (task is null) return Results.NotFound();

    var childrenCount = await tasks.CountChildrenAsync(id);
    Job? sourceJob = null;
    Job? assignedJob = null;
    var createdByJobId = ParseAgentJobId(task.CreatedBy);
    if (createdByJobId is not null)
        sourceJob = await jobs.GetByIdAsync(createdByJobId);
    if (!string.IsNullOrEmpty(task.AssignedJobId))
        assignedJob = await jobs.GetByIdAsync(task.AssignedJobId);
    return Results.Ok(ToTaskDto(task, sourceJob, childrenCount, assignedJob));
})
    .Produces<TaskDto>()
    .Produces(StatusCodes.Status404NotFound);

app.MapPost("/api/tasks/{id}/refresh-pr", async (
    string id,
    TaskRepository tasks,
    JobRepository jobs,
    JobEventPublisher eventPublisher) =>
{
    var task = await tasks.GetByIdAsync(id);
    if (task is null) return Results.NotFound();
    var job = string.IsNullOrEmpty(task.AssignedJobId)
        ? null
        : await jobs.GetByIdAsync(task.AssignedJobId);
    if (!TaskPrRefreshService.ShouldCheckPrForTask(task, job))
        return Results.BadRequest(new { error = "Task has no completed job with an open PR to check." });

    if (!eventPublisher.IsConfigured)
        return Results.Problem("Service Bus not configured — cannot enqueue PR status check.");

    var enqueued = await TaskPrRefreshService.EnqueueStatusChecksAsync([task], jobs, eventPublisher);
    return Results.Accepted(value: new { enqueued });
});

app.MapPost("/api/jobs/{id}/refresh-pr", async (
    string id,
    JobRepository jobs,
    JobEventPublisher eventPublisher) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();

    if (!await TaskPrRefreshService.EnqueueStatusCheckForJobAsync(job, jobs, eventPublisher))
    {
        if (!eventPublisher.IsConfigured)
            return Results.Problem("Service Bus not configured — cannot enqueue PR status check.");
        return Results.BadRequest(new { error = "Job has no open PR to check." });
    }

    return Results.Accepted();
});

app.MapMethods("/api/tasks/{id}", new[] { "PATCH" }, async (string id, [FromBody] UpdateTaskRequest req, TaskRepository tasks) =>
{
    var task = await tasks.GetByIdAsync(id);
    if (task is null) return Results.NotFound();

    if (req.Status != null)
    {
        if (!TaskStatuses.IsValid(req.Status))
            return Results.BadRequest(new { error = $"Invalid task status: {req.Status}" });
        var newStatus = TaskStatuses.Normalize(req.Status);
        task.Status = newStatus;
        if (TaskStatuses.Is(newStatus, TaskStatuses.Assigned) && task.StartedAt is null)
            task.StartedAt = DateTime.UtcNow;
        if (TaskStatuses.Is(newStatus, TaskStatuses.Ready))
        {
            task.CompletedAt = null;
            task.AssignedJobId = null;
        }
        if (TaskStatuses.IsAny(newStatus, TaskStatuses.Completed, TaskStatuses.Failed, TaskStatuses.Cancelled))
            task.CompletedAt ??= DateTime.UtcNow;
    }
    if (req.Title != null) task.Title = req.Title;
    if (req.Description != null) task.Description = req.Description;
    if (req.RoleId != null) task.RoleId = req.RoleId;
    if (req.Mode != null) task.Mode = req.Mode;
    if (req.AssignedJobId != null) task.AssignedJobId = req.AssignedJobId;
    if (req.Priority.HasValue) task.Priority = req.Priority.Value;

    await tasks.UpdateAsync(task);
    return Results.Ok(task);
});

app.MapPost("/api/tasks/{id}/note", async (string id, NoteTaskRequest req, TaskRepository tasks) =>
{
    var task = await tasks.GetByIdAsync(id);
    if (task is null) return Results.NotFound();

    var hasSummary = !string.IsNullOrWhiteSpace(req.Summary);
    var hasArtifacts = req.Artifacts is { Length: > 0 };
    if (!hasSummary && !hasArtifacts)
        return Results.BadRequest(new { error = "Provide summary and/or artifacts." });

    if (hasSummary)
    {
        var summary = req.Summary!.Trim();
        if (req.OnlyIfEmpty && !string.IsNullOrEmpty(task.ResultSummary))
        {
            // Worker fallback — leave existing agent notes untouched.
        }
        else if (req.Append && !string.IsNullOrEmpty(task.ResultSummary))
            task.ResultSummary = task.ResultSummary + "\n\n" + summary;
        else
            task.ResultSummary = summary;
    }

    if (hasArtifacts)
        task.ResultArtifacts = MergeTaskArtifacts(task.ResultArtifacts, req.Artifacts!);

    await tasks.UpdateAsync(task);
    return Results.Ok(task);
});

app.MapPost("/api/tasks/{id}/complete", async (string id, CompleteTaskRequest req, TaskRepository tasks) =>
{
    var task = await tasks.GetByIdAsync(id);
    if (task is null) return Results.NotFound();
    task.Status = TaskStatuses.Completed;
    task.ResultSummary = req.Summary;
    task.ResultArtifacts = req.Artifacts != null ? JsonSerializer.Serialize(req.Artifacts) : null;
    task.CompletedAt = DateTime.UtcNow;
    await tasks.UpdateAsync(task);
    await TaskLifecycle.UnlockDependentsAsync(tasks, task.Id);
    return Results.Ok(task);
});

app.MapPost("/api/tasks/{id}/fail", async (string id, FailTaskRequest req, TaskRepository tasks) =>
{
    var task = await tasks.GetByIdAsync(id);
    if (task is null) return Results.NotFound();
    task.Status = TaskStatuses.Failed;
    task.ResultSummary = $"[{req.Severity ?? "rework"}] {req.Reason}";
    task.CompletedAt = DateTime.UtcNow;
    await tasks.UpdateAsync(task);
    return Results.Ok(task);
});

app.MapGet("/api/tasks/{id}/children", async (string id, TaskRepository tasks) =>
{
    var parent = await tasks.GetByIdAsync(id);
    if (parent is null) return Results.NotFound();
    return Results.Ok(await tasks.GetChildrenAsync(id));
});

app.MapPost("/api/tasks/{id}/run", async (
    string id,
    RunTaskRequest? req,
    TaskRepository tasks,
    ProjectRepository projects,
    JobRepository jobs,
    JobProjectService jobProjects,
    JobProvisioningService provisioner) =>
{
    var task = await tasks.GetByIdAsync(id);
    if (task is null) return Results.NotFound();

    var activeJob = await jobs.GetActiveByTaskIdAsync(id);
    var (ok, error) = TaskJobService.ValidateCanRun(task, activeJob);
    if (!ok) return Results.Conflict(new { error });

    if (RootProject.IsRoot(task.ProjectId))
        return Results.BadRequest(new { error = "Task is unscoped — assign a repo project before running." });

    var project = await projects.GetByIdAsync(task.ProjectId);
    if (project is null)
        return Results.BadRequest(new { error = "Project not found." });

    var job = TaskJobService.CreateJobFromTask(task, project, req?.Model);
    await jobs.CreateAsync(job);
    await jobProjects.EnsureProjectForJobAsync(job);
    if (RepoBranchResolver.IsDefaultBranch(job.Branch))
    {
        try
        {
            await jobProjects.ResolveJobBranchAsync(job, job.Branch);
        }
        catch (InvalidOperationException ex)
        {
            job.Status = JobStatuses.Failed;
            job.ErrorMessage = ex.Message;
            job.CompletedAt = DateTime.UtcNow;
            await jobs.UpdateAsync(job);
            return Results.BadRequest(new { error = ex.Message, jobId = job.Id });
        }
    }

    task.Status = TaskStatuses.Assigned;
    task.AssignedJobId = job.Id;
    task.StartedAt ??= DateTime.UtcNow;
    task.CompletedAt = null;
    await tasks.UpdateAsync(task);

    var eventsRepo = app.Services.GetRequiredService<IServiceScopeFactory>();
    _ = Task.Run(async () =>
    {
        using var s = eventsRepo.CreateScope();
        await s.ServiceProvider.GetRequiredService<JobEventRepository>().AppendAsync(new JobEvent
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            JobId = job.Id,
            EventType = "job.created",
            Data = JsonSerializer.Serialize(new { jobId = job.Id, taskId = task.Id, repoUrl = job.RepoUrl }),
            CreatedAt = DateTime.UtcNow,
        });
    });

    provisioner.StartProvisioning(job.Id);

    Job? sourceJob = null;
    var createdByJobId = ParseAgentJobId(task.CreatedBy);
    if (createdByJobId is not null)
        sourceJob = await jobs.GetByIdAsync(createdByJobId);

    return Results.Created($"/api/jobs/{job.Id}", new { job, task = ToTaskDto(task, sourceJob) });
});

app.MapPost("/api/tasks/{id}/approve", async (string id, TaskRepository tasks) =>
{
    var task = await tasks.GetByIdAsync(id);
    if (task is null) return Results.NotFound();
    if (task.Status != TaskStatuses.WaitingHuman)
        return Results.BadRequest(new { error = "Task is not waiting for human approval." });

    task.Status = TaskStatuses.Ready;
    await tasks.UpdateAsync(task);
    return Results.Ok(task);
});

app.MapGet("/api/tasks/{id}/jobs", async (string id, TaskRepository tasks, JobRepository jobs) =>
{
    if (await tasks.GetByIdAsync(id) is null) return Results.NotFound();
    return Results.Ok(await jobs.ListByTaskIdAsync(id));
});

// --- Global Events Feed ---
app.MapGet("/api/events", async (
    JobEventRepository events,
    string? jobId,
    string? eventType,
    DateTime? since,
    int limit = 100) =>
{
    var result = await events.GetRecentAsync(jobId, eventType, since, Math.Min(limit, 500));
    return Results.Ok(result);
})
    .Produces<IEnumerable<JobEvent>>();

app.MapGet("/api/events/stream", async (JobEventRepository events, HttpContext ctx) =>
{
    ctx.Response.ContentType = "text/event-stream";
    ctx.Response.Headers.CacheControl = "no-cache";
    ctx.Response.Headers.Connection = "keep-alive";
    var ct = ctx.RequestAborted;
    var lastSeen = DateTime.UtcNow.AddSeconds(-1);
    try
    {
        while (!ct.IsCancellationRequested)
        {
            await Task.Delay(500, ct);
            var newEvts = await events.GetRecentAsync(null, null, lastSeen, 50);
            foreach (var evt in newEvts.OrderBy(e => e.CreatedAt))
            {
                await ctx.Response.WriteAsync(
                    $"data: {System.Text.Json.JsonSerializer.Serialize(evt)}\n\n", ct);
                await ctx.Response.Body.FlushAsync(ct);
                if (evt.CreatedAt > lastSeen) lastSeen = evt.CreatedAt;
            }
        }
    }
    catch (OperationCanceledException) { }
});

// --- SPA fallback (single registration — duplicate causes AmbiguousMatchException → 500) ---
app.MapFallbackToFile("index.html").AllowAnonymous();

// Explicit dashboard route aliases (prevents SPA 500s on direct deep-links)
app.MapFallback("/jobs/{*rest}", async (HttpContext ctx) =>
{
    ctx.Response.StatusCode = StatusCodes.Status200OK;
    ctx.Request.Path = "/index.html";
    await ctx.Response.SendFileAsync(Path.Combine(builder.Environment.ContentRootPath, "wwwroot", "index.html"));
}).AllowAnonymous();


app.Run();

static async Task<IResult> SendJobCommandAsync(
    string id,
    object body,
    [FromServices] ServiceBusClient? sbClient,
    JobRepository jobs,
    string commandName)
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();
    if (job.Status is not (JobStatuses.Running or JobStatuses.Paused or JobStatuses.WaitingHuman))
        return Results.BadRequest(new { error = $"Job is not accepting input (status={job.Status})" });
    if (sbClient is null)
        return Results.Problem("Service Bus not configured");

    try
    {
        var json = body is JsonElement el
            ? el.GetRawText()
            : System.Text.Json.JsonSerializer.Serialize(body);
        var sender = sbClient.CreateSender("job-commands");
        await sender.SendMessagesAsync([new ServiceBusMessage(json)
        {
            ApplicationProperties = { ["jobId"] = id }
        }]);
        await sender.CloseAsync();
        return Results.Ok();
    }
    catch (Exception ex)
    {
        return Results.Problem($"Failed to send {commandName} command: {ex.Message}");
    }
}

// --- DTOs ---
static string? ParseAgentJobId(string? createdBy)
{
    if (string.IsNullOrEmpty(createdBy)) return null;
    if (!createdBy.StartsWith("agent:", StringComparison.OrdinalIgnoreCase)) return null;
    var id = createdBy["agent:".Length..];
    return string.IsNullOrEmpty(id) ? null : id;
}

static TaskDto ToTaskDto(
    AgentTask task,
    Job? sourceJob = null,
    int? childrenCount = null,
    Job? assignedJob = null) => new(
        task.Id,
        task.ProjectId,
        task.ParentId,
        task.Title,
        task.Description,
        task.Status,
        task.Priority,
        task.AssignedJobId,
        task.RoleId,
        task.Mode,
        task.DependencyIds,
        task.DependencyRule,
        task.ResultSummary,
        task.ResultArtifacts,
        task.SessionId,
        task.GitBranch,
        task.CreatedBy,
        task.CreatedAt,
        task.StartedAt,
        task.CompletedAt,
        childrenCount,
        sourceJob is null ? null : new TaskSourceJobDto(
            sourceJob.Id,
            sourceJob.Model,
            sourceJob.Status.ToString(),
            sourceJob.Prompt.Length <= 80 ? sourceJob.Prompt : sourceJob.Prompt[..80] + "…"),
        assignedJob is null ? null : new TaskAssignedJobDto(
            assignedJob.Id,
            assignedJob.Status.ToString(),
            assignedJob.PrUrl,
            assignedJob.PrId,
            assignedJob.PrStatus,
            assignedJob.PrProvider));

static string MergeTaskArtifacts(string? existing, string[] incoming)
{
    var merged = new List<string>();
    if (!string.IsNullOrEmpty(existing))
    {
        try
        {
            merged.AddRange(JsonSerializer.Deserialize<string[]>(existing) ?? []);
        }
        catch
        {
            merged.AddRange(existing.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries));
        }
    }

    foreach (var item in incoming)
    {
        if (!string.IsNullOrWhiteSpace(item) && !merged.Contains(item, StringComparer.Ordinal))
            merged.Add(item.Trim());
    }

    return JsonSerializer.Serialize(merged);
}

record CreateJobRequest(string RepoUrl, string Prompt, string? Branch, string? Model, string? ProjectId, string? CredentialName, string? Title = null, string? RoleId = null, string? Description = null);
record CreateProjectRequest(string Name, string RepoUrl, string? Branch, string? DefaultModel);
record HitlResponse(JsonElement Payload);
record CreateTaskRequest(
    string Title, string? Description, string? ProjectId, string? ParentId,
    string? RoleId, string? Mode, string[]? DependencyIds, string? DependencyRule,
    int? Priority, string? CreatedBy);
record UpdateTaskRequest(string? Title, string? Status, string? Description, string? RoleId, string? Mode, string? AssignedJobId, int? Priority);
record NoteTaskRequest(string? Summary, string[]? Artifacts, bool Append = false, bool OnlyIfEmpty = false);
record CompleteTaskRequest(string Summary, string[]? Artifacts);
record FailTaskRequest(string Reason, string? Severity);
record RunTaskRequest(string? Model);
record CreateCredentialRequest(string Name, string Type, string Pat);
record SteerRequest(string Text);
record CreatePrRequest(string? Title, string? Description);

// --- OpenAPI response DTOs (ADR-14) ---
record TaskSourceJobDto(string Id, string Model, string Status, string PromptPreview);
record TaskAssignedJobDto(string Id, string Status, string? PrUrl, int? PrId, string? PrStatus, string? PrProvider);
record TaskDto(
    string Id, string? ProjectId, string? ParentId, string Title, string Description,
    string Status, int Priority, string? AssignedJobId, string? RoleId, string Mode,
    string? DependencyIds, string DependencyRule, string? ResultSummary, string? ResultArtifacts,
    string? SessionId, string? GitBranch, string CreatedBy, DateTime CreatedAt,
    DateTime? StartedAt, DateTime? CompletedAt, int? ChildrenCount,
    TaskSourceJobDto? SourceJob, TaskAssignedJobDto? AssignedJob);
record JobEventLogEntryDto(string Id, string JobId, string EventType, string Data, DateTime CreatedAt);
record ReconcileResponse(bool Reconciled, Job Job, string? PrUrl);
record CreatePrResponse(string Url, int? PrId, string? Provider, bool Existing);
record CreatedJobResponse(Job Job, AgentTask Task);
record DefaultBranchResponse(string Branch, string Source);
record ErrorResponse(string Error);
