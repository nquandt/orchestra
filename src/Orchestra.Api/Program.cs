using System.Text.Json;
using Azure.Identity;
using Orchestra.Api.Services;
using Orchestra.Shared.Data;
using Orchestra.Shared.Models;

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

builder.Services.AddSingleton<RpcBridgeService>();
builder.Services.AddSingleton<CredentialService>();

builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
    p.AllowAnyOrigin().AllowAnyMethod().AllowAnyHeader()));

builder.Services.ConfigureHttpJsonOptions(o =>
    o.SerializerOptions.Converters.Add(new System.Text.Json.Serialization.JsonStringEnumConverter()));

var app = builder.Build();

app.MapDefaultEndpoints();
app.UseCors();
app.UseDefaultFiles();
if (Directory.Exists(Path.Combine(builder.Environment.ContentRootPath, "wwwroot")))
    app.UseStaticFiles();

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

// --- Health ---
app.MapGet("/api/health", () => new { service = "Orchestra.Api", status = "running" });

// --- Jobs ---
app.MapGet("/api/jobs", async (JobRepository jobs) =>
    await jobs.ListOrderedAsync());

app.MapGet("/api/jobs/{id}", async (string id, JobRepository jobs) =>
    await jobs.GetByIdAsync(id) is { } job ? Results.Ok(job) : Results.NotFound());

app.MapPost("/api/jobs", async (
    CreateJobRequest req,
    JobRepository jobs,
    ISandboxService sandbox,
    RpcBridgeService rpc,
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

            var info = await sandbox.ProvisionAsync(bgJob,
                bgJob.CredentialName != null
                    ? await scope.ServiceProvider.GetRequiredService<CredentialService>()
                        .GetCredentialAsync(bgJob.CredentialName)
                    : null);

            bgJob.ContainerId = info.ContainerId;
            bgJob.ContainerHost = info.Host;
            bgJob.ContainerPort = info.Port;

            await Task.Delay(5000);
            await rpc.ConnectAsync(bgJob.Id, info.Host, info.Port, info.Secret);

            bgJob.Status = JobStatus.Running;
            bgJob.StartedAt = DateTime.UtcNow;
            await bgJobs.UpdateAsync(bgJob);

            await rpc.SendCommandAsync(bgJob.Id, new { type = "prompt", message = bgJob.Prompt });
            logger.LogInformation("Job {JobId} is running", bgJob.Id);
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
    ISandboxService sandbox,
    RpcBridgeService rpc) =>
{
    var job = await jobs.GetByIdAsync(id);
    if (job is null) return Results.NotFound();

    await rpc.DisconnectAsync(id);
    if (!string.IsNullOrEmpty(job.ContainerId))
        try { await sandbox.DeleteAsync(job.ContainerId); } catch { }

    job.Status = JobStatus.Cancelled;
    job.CompletedAt = DateTime.UtcNow;
    await jobs.UpdateAsync(job);
    return Results.Ok(job);
});

// --- SSE Event Stream (SQL polling) ---
app.MapGet("/api/jobs/{id}/events", async (
    string id,
    JobRepository jobs,
    JobEventRepository events,
    HttpContext ctx) =>
{
    ctx.Response.ContentType = "text/event-stream";
    ctx.Response.Headers.CacheControl = "no-cache";
    ctx.Response.Headers.Connection = "keep-alive";

    var ct = ctx.RequestAborted;
    DateTime? lastSeen = null;
    var noNewEventsSince = DateTime.UtcNow;

    try
    {
        while (!ct.IsCancellationRequested)
        {
            var newEvents = await events.GetByJobIdAsync(id, lastSeen);
            foreach (var evt in newEvents)
            {
                await ctx.Response.WriteAsync($"data: {evt.Data}\n\n", ct);
                await ctx.Response.Body.FlushAsync(ct);
                lastSeen = evt.CreatedAt;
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
                break;

            await Task.Delay(500, ct);
        }
    }
    catch (OperationCanceledException) { }
});

// --- HITL ---
app.MapPost("/api/jobs/{id}/hitl/respond", async (string id, HitlResponse response, RpcBridgeService rpc) =>
{
    try { await rpc.SendCommandAsync(id, response.Payload); return Results.Ok(); }
    catch (InvalidOperationException) { return Results.NotFound(); }
});

// --- Projects ---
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
app.MapGet("/api/models", () => new[]
{
    new { id = "gpt-5.4-nano", name = "GPT 5.4 Nano", provider = "OpenAI" },
    new { id = "Kimi-K2.6", name = "Kimi K2.6", provider = "MoonshotAI" }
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

// SPA fallback
app.MapFallbackToFile("index.html");

app.Run();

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
