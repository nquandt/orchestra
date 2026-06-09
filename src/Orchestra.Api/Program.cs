using System.Text.Json;
using Azure.Identity;
using Azure.Messaging.ServiceBus;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Identity.Web;
using Orchestra.Api.Services;
using Orchestra.Shared.Data;
using Orchestra.Shared.Models;
using Orchestra.Shared.Services;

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

// Database: build connection string — SQL Server via Aspire or SQLite fallback
var sqlConn = builder.Configuration.GetConnectionString("orchestradb");
var connStr = !string.IsNullOrEmpty(sqlConn)
    ? sqlConn
    : $"Data Source={Path.GetFullPath(Path.Combine(builder.Environment.ContentRootPath, "..", "..", "orchestra.db"))}";

DataServiceExtensions.RegisterDapperTypeHandlers();
builder.Services.AddSingleton<IDbConnectionFactory>(new DbConnectionFactory(connStr));
builder.Services.AddScoped<JobRepository>();
builder.Services.AddScoped<JobEventRepository>();
builder.Services.AddScoped<ProjectRepository>();
builder.Services.AddScoped<TaskRepository>();

// Sandbox service
if (builder.Configuration["Sandbox:Provider"] == "aca" ||
    (!string.IsNullOrEmpty(builder.Configuration["Sandbox:Group"]) && builder.Configuration["Sandbox:Provider"] != "docker"))
    builder.Services.AddSingleton<ISandboxService, AcaSandboxService>();
else
    builder.Services.AddSingleton<ISandboxService, DockerSandboxService>();

// Service Bus client for sending job commands (steer, cancel)
builder.Services.AddSingleton(sp =>
{
    var cfg = sp.GetRequiredService<IConfiguration>();
    var conn = cfg.GetConnectionString("messaging") ?? cfg["SERVICE_BUS_CONNECTION"] ?? "";
    return string.IsNullOrEmpty(conn)
        ? null!
        : new ServiceBusClient(conn);
});

builder.Services.AddSingleton<CredentialService>();
builder.Services.AddHttpClient();
builder.Services.AddSingleton<PullRequestService>();

builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
    p.AllowAnyOrigin().AllowAnyMethod().AllowAnyHeader()));

builder.Services.ConfigureHttpJsonOptions(o =>
    o.SerializerOptions.Converters.Add(new System.Text.Json.Serialization.JsonStringEnumConverter()));

var app = builder.Build();

app.MapDefaultEndpoints();
app.UseCors();
// Static files must be served BEFORE auth middleware
app.UseDefaultFiles();
app.UseStaticFiles();

app.UseAuthentication();
app.UseAuthorization();

// Run DbUp migrations
var startupLogger = app.Services.GetRequiredService<ILogger<Program>>();
try
{
    DatabaseMigrator.Migrate(connStr, startupLogger);
    startupLogger.LogInformation("Database migrations complete");
}
catch (Exception ex)
{
    startupLogger.LogError(ex, "Database migration failed — app may not function correctly");
}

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
    await jobs.ListOrderedAsync(includeArchived: includeArchived));

app.MapGet("/api/jobs/{id}", async (string id, JobRepository jobs, JobEventRepository jobEvents) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();
    if (string.IsNullOrEmpty(job.GitCommitSha))
    {
        var events = await jobEvents.GetByJobIdAsync(id);
        if (JobLifecycle.HydrateGitFromEvents(job, events))
            await jobs.UpdateAsync(job);
    }
    return Results.Ok(job);
});

app.MapPost("/api/jobs", async (
    CreateJobRequest req,
    JobRepository jobs,
    ISandboxService sandbox,
    ILogger<Program> logger) =>
{
    var job = new Job
    {
        RepoUrl = req.RepoUrl,
        Branch = req.Branch ?? "main",
        Prompt = req.Prompt,
        Model = req.Model ?? "gpt-5.4-nano",
        ProjectId = req.ProjectId,
        CredentialName = req.CredentialName,
        Status = JobStatus.Queued,
    };
    await jobs.CreateAsync(job);

    // Emit synthetic job.created event
    var eventsRepo = app.Services.GetRequiredService<IServiceScopeFactory>();
    _ = Task.Run(async () =>
    {
        using var s = eventsRepo.CreateScope();
        await s.ServiceProvider.GetRequiredService<JobEventRepository>().AppendAsync(new Orchestra.Shared.Models.JobEvent
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            JobId = job.Id,
            EventType = "job.created",
            Data = System.Text.Json.JsonSerializer.Serialize(new { jobId = job.Id, repoUrl = job.RepoUrl, prompt = job.Prompt[..Math.Min(100, job.Prompt.Length)] }),
            CreatedAt = DateTime.UtcNow
        });
    });

    var jobId = job.Id;
    var scopeFactory = app.Services.GetRequiredService<IServiceScopeFactory>();
    _ = Task.Run(async () =>
    {
        using var scope = scopeFactory.CreateScope();
        var bgJobs = scope.ServiceProvider.GetRequiredService<JobRepository>();
        var bgJob = await bgJobs.GetByIdAsync(jobId);
        if (bgJob is null) return;

        try
        {
            bgJob.Status = JobStatus.Provisioning;
            await bgJobs.UpdateAsync(bgJob);

            var creds = scope.ServiceProvider.GetRequiredService<CredentialService>();
            var gitCredential = await creds.ResolveCredentialAsync(bgJob.CredentialName, bgJob.RepoUrl);
            if (gitCredential is null)
                logger.LogWarning("Job {JobId}: no git credential resolved for {Repo}", bgJob.Id, bgJob.RepoUrl);

            var info = await sandbox.ProvisionAsync(bgJob, gitCredential);

            bgJob.ContainerId = info.ContainerId;
            bgJob.ContainerHost = info.Host;
            bgJob.ContainerPort = info.Port;

            // Emit sandbox.created event
            var bgEvents = scope.ServiceProvider.GetRequiredService<JobEventRepository>();
            await bgEvents.AppendAsync(new Orchestra.Shared.Models.JobEvent
            {
                Id = Guid.NewGuid().ToString("N")[..12],
                JobId = bgJob.Id,
                EventType = "sandbox.created",
                Data = System.Text.Json.JsonSerializer.Serialize(new { jobId = bgJob.Id, sandboxId = info.ContainerId }),
                CreatedAt = DateTime.UtcNow
            });

            await Task.Delay(5000);
            // Worker handles its own lifecycle via Service Bus — no RPC connection needed

            bgJob.Status = JobStatus.Running;
            bgJob.StartedAt = DateTime.UtcNow;
            await bgJobs.UpdateAsync(bgJob);

            // Emit job.running event
            await bgEvents.AppendAsync(new Orchestra.Shared.Models.JobEvent
            {
                Id = Guid.NewGuid().ToString("N")[..12],
                JobId = bgJob.Id,
                EventType = "job.running",
                Data = System.Text.Json.JsonSerializer.Serialize(new { jobId = bgJob.Id, sandboxId = info.ContainerId }),
                CreatedAt = DateTime.UtcNow
            });

            logger.LogInformation("Job {JobId} sandbox provisioned: {SandboxId}", bgJob.Id, info.ContainerId);
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Failed to provision job {JobId}", bgJob.Id);
            bgJob.Status = JobStatus.Failed;
            bgJob.ErrorMessage = ex.Message;
            await bgJobs.UpdateAsync(bgJob);
        }
    });

    return Results.Created($"/api/jobs/{job.Id}", job);
});

app.MapDelete("/api/jobs/{id}", async (
    string id,
    JobRepository jobs,
    ISandboxService sandbox) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();

    if (!string.IsNullOrEmpty(job.ContainerId))
        try { await sandbox.DeleteAsync(job.ContainerId); } catch { }

    job.Status = JobStatus.Cancelled;
    job.CompletedAt = DateTime.UtcNow;
    await jobs.UpdateAsync(job);
    return Results.Ok(job);
});

app.MapPost("/api/jobs/{id}/archive", async (string id, JobRepository jobs) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();

    if (job.Status is not (JobStatus.Completed or JobStatus.Failed or JobStatus.Cancelled))
        return Results.BadRequest(new { error = "Only completed, failed, or cancelled jobs can be archived." });

    if (!job.IsArchived)
    {
        job.IsArchived = true;
        await jobs.SetArchivedAsync(id, true);
    }

    return Results.Ok(job);
});

// --- SSE Event Stream (SQL polling) ---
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

            var isTerminal = job.Status is JobStatus.Completed or JobStatus.Failed or JobStatus.Cancelled;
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
    ServiceBusClient? sbClient,
    JobRepository jobs) =>
    await SendJobCommandAsync(id, new { type = "hitl_response", payload = req.Payload }, sbClient, jobs, "hitl_response"));

app.MapPost("/api/jobs/{id}/follow-up", async (
    string id,
    SteerRequest req,
    ServiceBusClient? sbClient,
    JobRepository jobs) =>
    await SendJobCommandAsync(id, new { type = "follow_up", text = req.Text }, sbClient, jobs, "follow_up"));

app.MapPost("/api/jobs/{id}/pr", async (
    string id,
    CreatePrRequest? req,
    JobRepository jobs,
    JobEventRepository jobEvents,
    CredentialService creds,
    PullRequestService prService,
    ILogger<Program> logger) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();

    if (!string.IsNullOrEmpty(job.PrUrl))
        return Results.Ok(new { url = job.PrUrl, existing = true });

    if (job.Status is JobStatus.Queued or JobStatus.Provisioning or JobStatus.Running)
        return Results.BadRequest(new { error = $"Job is still running (status={job.Status})" });

    if (string.IsNullOrEmpty(job.GitCommitSha))
    {
        var events = await jobEvents.GetByJobIdAsync(id);
        if (JobLifecycle.HydrateGitFromEvents(job, events))
            await jobs.UpdateAsync(job);
    }

    job.WorkBranch ??= $"orchestra/{job.Id}";
    if (string.IsNullOrEmpty(job.GitCommitSha))
        return Results.BadRequest(new { error = "No commits were pushed for this job — nothing to open a PR from. Check worker git push logs." });

    var credential = await creds.ResolveCredentialAsync(job.CredentialName, job.RepoUrl);
    if (credential is null)
        return Results.Problem("No git credential configured for this repository");

    try
    {
        var result = await prService.CreatePullRequestAsync(job, credential, req?.Title, req?.Description);
        job.PrUrl = result.Url;
        job.WorkBranch ??= $"orchestra/{job.Id}";
        await jobs.UpdateAsync(job);

        await jobEvents.AppendAsync(new JobEvent
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            JobId = job.Id,
            EventType = "pr.created",
            Data = JsonSerializer.Serialize(new
            {
                type = "pr.created",
                jobId = job.Id,
                url = result.Url,
                prId = result.PrId,
                provider = result.Provider,
                sourceBranch = job.WorkBranch,
                targetBranch = job.Branch,
            }),
            CreatedAt = DateTime.UtcNow
        });

        return Results.Ok(new { url = result.Url, prId = result.PrId, provider = result.Provider });
    }
    catch (Exception ex)
    {
        logger.LogError(ex, "Failed to create PR for job {JobId}", id);
        await jobEvents.AppendAsync(new JobEvent
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            JobId = job.Id,
            EventType = "pr.failed",
            Data = JsonSerializer.Serialize(new { type = "pr.failed", jobId = job.Id, error = ex.Message }),
            CreatedAt = DateTime.UtcNow
        });
        return Results.Problem(detail: ex.Message, title: "Pull request creation failed");
    }
});

// --- Steer running job (publishes to job-commands Service Bus queue) ---
app.MapPost("/api/jobs/{id}/steer", async (
    string id,
    SteerRequest req,
    ServiceBusClient? sbClient,
    JobRepository jobs) =>
    await SendJobCommandAsync(id, new { type = "steer", text = req.Text }, sbClient, jobs, "steer"));
app.MapGet("/api/projects", async (ProjectRepository projects) =>
    await projects.ListAsync());

app.MapPost("/api/projects", async (CreateProjectRequest req, ProjectRepository projects) =>
{
    var project = new Project
    {
        Name = req.Name,
        RepoUrl = req.RepoUrl,
        Branch = req.Branch ?? "main",
        DefaultModel = req.DefaultModel ?? "gpt-5.4-nano",
    };
    await projects.CreateAsync(project);
    return Results.Created($"/api/projects/{project.Id}", project);
});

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
app.MapPost("/api/tasks", async (CreateTaskRequest req, TaskRepository tasks) =>
{
    var task = new AgentTask
    {
        Title = req.Title,
        Description = req.Description ?? string.Empty,
        ProjectId = req.ProjectId,
        ParentId = req.ParentId,
        RoleId = req.RoleId,
        Mode = req.Mode ?? "wait-for-human",
        DependencyIds = req.DependencyIds != null ? string.Join(",", req.DependencyIds) : null,
        DependencyRule = req.DependencyRule ?? "all",
        Priority = req.Priority ?? 100,
        CreatedBy = req.CreatedBy ?? string.Empty,
        Status = (req.DependencyIds == null || req.DependencyIds.Length == 0)
            ? Orchestra.Shared.Models.TaskStatus.Ready
            : Orchestra.Shared.Models.TaskStatus.Pending,
    };
    await tasks.CreateAsync(task);
    return Results.Created($"/api/tasks/{task.Id}", task);
});

app.MapGet("/api/tasks", async (
    TaskRepository tasks,
    string? projectId, string? status, string? roleId, string? parentId) =>
    Results.Ok(await tasks.ListAsync(projectId, status, roleId, parentId)));

app.MapGet("/api/tasks/{id}", async (string id, TaskRepository tasks) =>
{
    var task = await tasks.GetByIdAsync(id);
    if (task is null) return Results.NotFound();
    var childrenCount = await tasks.CountChildrenAsync(id);
    return Results.Ok(new
    {
        task.Id, task.ProjectId, task.ParentId, task.Title, task.Description,
        task.Status, task.Priority, task.AssignedJobId, task.RoleId, task.Mode,
        task.DependencyIds, task.DependencyRule, task.ResultSummary, task.ResultArtifacts,
        task.SessionId, task.GitBranch, task.CreatedBy, task.CreatedAt,
        task.StartedAt, task.CompletedAt, ChildrenCount = childrenCount,
    });
});

app.MapMethods("/api/tasks/{id}", new[] { "PATCH" }, async (string id, UpdateTaskRequest req, TaskRepository tasks) =>
{
    var task = await tasks.GetByIdAsync(id);
    if (task is null) return Results.NotFound();

    if (req.Status != null && Enum.TryParse<Orchestra.Shared.Models.TaskStatus>(req.Status, true, out var newStatus))
    {
        task.Status = newStatus;
        if (newStatus == Orchestra.Shared.Models.TaskStatus.Assigned && task.StartedAt is null)
            task.StartedAt = DateTime.UtcNow;
    }
    if (req.Description != null) task.Description = req.Description;
    if (req.RoleId != null) task.RoleId = req.RoleId;
    if (req.AssignedJobId != null) task.AssignedJobId = req.AssignedJobId;
    if (req.Priority.HasValue) task.Priority = req.Priority.Value;

    await tasks.UpdateAsync(task);
    return Results.Ok(task);
});

app.MapPost("/api/tasks/{id}/complete", async (string id, CompleteTaskRequest req, TaskRepository tasks) =>
{
    var task = await tasks.GetByIdAsync(id);
    if (task is null) return Results.NotFound();
    task.Status = Orchestra.Shared.Models.TaskStatus.Completed;
    task.ResultSummary = req.Summary;
    task.ResultArtifacts = req.Artifacts != null ? JsonSerializer.Serialize(req.Artifacts) : null;
    task.CompletedAt = DateTime.UtcNow;
    await tasks.UpdateAsync(task);
    return Results.Ok(task);
});

app.MapPost("/api/tasks/{id}/fail", async (string id, FailTaskRequest req, TaskRepository tasks) =>
{
    var task = await tasks.GetByIdAsync(id);
    if (task is null) return Results.NotFound();
    task.Status = Orchestra.Shared.Models.TaskStatus.Failed;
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
});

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
    ServiceBusClient? sbClient,
    JobRepository jobs,
    string commandName)
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();
    if (job.Status is not (JobStatus.Running or JobStatus.Paused or JobStatus.WaitingHuman))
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
record CreateJobRequest(string RepoUrl, string Prompt, string? Branch, string? Model, string? ProjectId, string? CredentialName);
record CreateProjectRequest(string Name, string RepoUrl, string? Branch, string? DefaultModel);
record HitlResponse(JsonElement Payload);
record CreateTaskRequest(
    string Title, string? Description, string? ProjectId, string? ParentId,
    string? RoleId, string? Mode, string[]? DependencyIds, string? DependencyRule,
    int? Priority, string? CreatedBy);
record UpdateTaskRequest(string? Status, string? Description, string? RoleId, string? AssignedJobId, int? Priority);
record CompleteTaskRequest(string Summary, string[]? Artifacts);
record FailTaskRequest(string Reason, string? Severity);
record CreateCredentialRequest(string Name, string Type, string Pat);
record SteerRequest(string Text);
record CreatePrRequest(string? Title, string? Description);
