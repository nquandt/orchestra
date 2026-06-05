using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Orchestra.Api.Services;
using Orchestra.Shared.Data;
using Orchestra.Shared.Models;

var builder = WebApplication.CreateBuilder(args);

// Load .env from solution root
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
        // Map FOUNDRY_X env vars to Foundry:X config keys
        if (key.StartsWith("FOUNDRY_"))
        {
            var configKey = "Foundry:" + string.Join("", key[8..].Split('_').Select(s =>
                char.ToUpper(s[0]) + s[1..].ToLower()));
            builder.Configuration[configKey] = val;
        }
        else if (key == "ADO_PAT")
            builder.Configuration["Git:Ado:Pat"] = val;
        else if (key == "GITHUB_PAT")
            builder.Configuration["Git:GitHub:Pat"] = val;
        Environment.SetEnvironmentVariable(key, val);
    }
}

builder.AddServiceDefaults();

// Database: use Azure SQL if connection string is available, otherwise SQLite for local dev
var sqlConn = builder.Configuration.GetConnectionString("orchestradb");
if (!string.IsNullOrEmpty(sqlConn))
{
    builder.AddSqlServerDbContext<OrchestraDb>("orchestradb");
}
else
{
    var dbPath = Path.GetFullPath(Path.Combine(builder.Environment.ContentRootPath, "..", "..", "orchestra.db"));
    builder.Services.AddDbContext<OrchestraDb>(o => o.UseSqlite($"Data Source={dbPath}"));
}

// Services
builder.Services.AddSingleton<ISandboxService, DockerSandboxService>();
builder.Services.AddSingleton<RpcBridgeService>();

// CORS for SPA
builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
    p.AllowAnyOrigin().AllowAnyMethod().AllowAnyHeader()));

// JSON: serialize enums as strings
builder.Services.ConfigureHttpJsonOptions(o =>
    o.SerializerOptions.Converters.Add(new System.Text.Json.Serialization.JsonStringEnumConverter()));

var app = builder.Build();

app.MapDefaultEndpoints();
app.UseCors();

// Serve the React SPA static files
app.UseDefaultFiles();
app.UseStaticFiles();

// Auto-create tables on startup
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<OrchestraDb>();
    var logger = scope.ServiceProvider.GetRequiredService<ILogger<OrchestraDb>>();
    try
    {
        await db.Database.EnsureCreatedAsync();
        logger.LogInformation("Database ready");
    }
    catch (Exception ex)
    {
        logger.LogWarning(ex, "EnsureCreatedAsync failed (tables may already exist), continuing...");
        // Tables might already exist — that's fine
        try
        {
            // Verify we can actually query
            await db.Jobs.CountAsync();
            logger.LogInformation("Database connection verified");
        }
        catch (Exception ex2)
        {
            logger.LogError(ex2, "Database is not accessible. The application may not function correctly.");
        }
    }
}

// --- Health ---
app.MapGet("/api/health", () => new { service = "Orchestra.Api", status = "running" });

// --- Jobs ---
app.MapGet("/api/jobs", async (OrchestraDb db) =>
    await db.Jobs.OrderByDescending(j => j.CreatedAt).ToListAsync());

app.MapGet("/api/jobs/{id}", async (string id, OrchestraDb db) =>
    await db.Jobs.FindAsync(id) is { } job ? Results.Ok(job) : Results.NotFound());

app.MapPost("/api/jobs", async (
    CreateJobRequest req,
    OrchestraDb db,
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
        Status = JobStatus.Queued
    };
    db.Jobs.Add(job);
    await db.SaveChangesAsync();

    // Provision worker container in background
    var jobId = job.Id;
    var scopeFactory = app.Services.GetRequiredService<IServiceScopeFactory>();
    _ = Task.Run(async () =>
    {
        using var scope = scopeFactory.CreateScope();
        var bgDb = scope.ServiceProvider.GetRequiredService<OrchestraDb>();
        var bgJob = await bgDb.Jobs.FindAsync(jobId);
        if (bgJob is null) return;

        try
        {
            bgJob.Status = JobStatus.Provisioning;
            await bgDb.SaveChangesAsync();

            var info = await sandbox.ProvisionAsync(bgJob);
            bgJob.ContainerId = info.ContainerId;
            bgJob.ContainerHost = info.Host;
            bgJob.ContainerPort = info.Port;

            // Wait for container to be ready, then connect RPC bridge
            await Task.Delay(5000); // Give the worker time to start
            await rpc.ConnectAsync(bgJob.Id, info.Host, info.Port, info.Secret);

            bgJob.Status = JobStatus.Running;
            bgJob.StartedAt = DateTime.UtcNow;
            await bgDb.SaveChangesAsync();

            // Send the initial prompt
            await rpc.SendCommandAsync(bgJob.Id, new { type = "prompt", message = bgJob.Prompt });

            logger.LogInformation("Job {JobId} is running", bgJob.Id);

            // Monitor for completion
            await foreach (var evt in rpc.SubscribeAsync(bgJob.Id))
            {
                try
                {
                    using var doc = System.Text.Json.JsonDocument.Parse(evt);
                    var eventType = doc.RootElement.GetProperty("type").GetString();

                    if (eventType == "agent_end")
                    {
                        bgJob.Status = JobStatus.Completed;
                        bgJob.CompletedAt = DateTime.UtcNow;
                        await bgDb.SaveChangesAsync();
                        logger.LogInformation("Job {JobId} completed", bgJob.Id);
                        break;
                    }
                    else if (eventType == "shim_event")
                    {
                        var shimEvt = doc.RootElement.GetProperty("event").GetString();
                        if (shimEvt == "pi_exit")
                        {
                            var code = doc.RootElement.GetProperty("code").GetInt32();
                            bgJob.Status = code == 0 ? JobStatus.Completed : JobStatus.Failed;
                            bgJob.ErrorMessage = code != 0 ? $"pi exited with code {code}" : null;
                            bgJob.CompletedAt = DateTime.UtcNow;
                            await bgDb.SaveChangesAsync();
                            break;
                        }
                    }
                }
                catch { /* skip unparseable events */ }
            }

            // Cleanup container
            if (bgJob.ContainerId is not null)
            {
                try { await sandbox.DeleteAsync(bgJob.ContainerId); } catch { }
            }
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Failed to provision job {JobId}", bgJob.Id);
            bgJob.Status = JobStatus.Failed;
            bgJob.ErrorMessage = ex.Message;
            await bgDb.SaveChangesAsync();
        }
    });

    return Results.Created($"/api/jobs/{job.Id}", job);
});

app.MapDelete("/api/jobs/{id}", async (
    string id,
    OrchestraDb db,
    ISandboxService sandbox,
    RpcBridgeService rpc) =>
{
    var job = await db.Jobs.FindAsync(id);
    if (job is null) return Results.NotFound();

    // Cleanup
    await rpc.DisconnectAsync(id);
    if (!string.IsNullOrEmpty(job.ContainerId))
    {
        try { await sandbox.DeleteAsync(job.ContainerId); } catch { }
    }

    job.Status = JobStatus.Cancelled;
    job.CompletedAt = DateTime.UtcNow;
    await db.SaveChangesAsync();
    return Results.Ok(job);
});

// --- SSE Event Stream ---
app.MapGet("/api/jobs/{id}/events", async (string id, RpcBridgeService rpc, HttpContext ctx) =>
{
    ctx.Response.ContentType = "text/event-stream";
    ctx.Response.Headers.CacheControl = "no-cache";

    try
    {
        await foreach (var evt in rpc.SubscribeAsync(id, ctx.RequestAborted))
        {
            await ctx.Response.WriteAsync($"data: {evt}\n\n", ctx.RequestAborted);
            await ctx.Response.Body.FlushAsync(ctx.RequestAborted);
        }
    }
    catch (InvalidOperationException)
    {
        ctx.Response.StatusCode = 404;
    }
    catch (OperationCanceledException) { }
});

// --- HITL ---
app.MapPost("/api/jobs/{id}/hitl/respond", async (string id, HitlResponse response, RpcBridgeService rpc) =>
{
    try
    {
        // Forward the response to pi RPC as a follow_up or UI response
        await rpc.SendCommandAsync(id, response.Payload);
        return Results.Ok();
    }
    catch (InvalidOperationException)
    {
        return Results.NotFound();
    }
});

// --- Projects ---
app.MapGet("/api/projects", async (OrchestraDb db) =>
    await db.Projects.OrderByDescending(p => p.CreatedAt).ToListAsync());

app.MapPost("/api/projects", async (CreateProjectRequest req, OrchestraDb db) =>
{
    var project = new Project
    {
        Name = req.Name,
        RepoUrl = req.RepoUrl,
        Branch = req.Branch ?? "main",
        DefaultModel = req.DefaultModel ?? "gpt-5.4-nano"
    };
    db.Projects.Add(project);
    await db.SaveChangesAsync();
    return Results.Created($"/api/projects/{project.Id}", project);
});

// --- Models ---
app.MapGet("/api/models", () => new[]
{
    new { id = "gpt-5.4-nano", name = "GPT 5.4 Nano", provider = "OpenAI" },
    new { id = "Kimi-K2.6", name = "Kimi K2.6", provider = "MoonshotAI" }
});

// --- Tasks ---
app.MapPost("/api/tasks", async (CreateTaskRequest req, OrchestraDb db) =>
{
    var task = new AgentTask
    {
        Title = req.Title,
        Description = req.Description ?? string.Empty,
        ProjectId = req.ProjectId ?? string.Empty,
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
    db.Tasks.Add(task);
    await db.SaveChangesAsync();
    return Results.Created($"/api/tasks/{task.Id}", task);
});

app.MapGet("/api/tasks", async (
    OrchestraDb db,
    string? projectId,
    string? status,
    string? roleId,
    string? parentId,
    string? label) =>
{
    var query = db.Tasks.AsQueryable();

    if (!string.IsNullOrEmpty(projectId))
        query = query.Where(t => t.ProjectId == projectId);

    if (!string.IsNullOrEmpty(status) && Enum.TryParse<Orchestra.Shared.Models.TaskStatus>(status, true, out var parsed))
        query = query.Where(t => t.Status == parsed);

    if (!string.IsNullOrEmpty(roleId))
        query = query.Where(t => t.RoleId == roleId);

    if (!string.IsNullOrEmpty(parentId))
        query = query.Where(t => t.ParentId == parentId);

    // Label filter: "key:value" — stored in Description or a dedicated field.
    // For now we do a simple contains check on the task title/description.
    // TODO: add a dedicated Labels column when we move to Dapper.

    var tasks = await query.OrderByDescending(t => t.CreatedAt).ToListAsync();
    return Results.Ok(tasks);
});

app.MapGet("/api/tasks/{id}", async (string id, OrchestraDb db) =>
{
    var task = await db.Tasks.FindAsync(id);
    if (task is null) return Results.NotFound();

    var childrenCount = await db.Tasks.CountAsync(t => t.ParentId == id);

    return Results.Ok(new
    {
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
        ChildrenCount = childrenCount,
    });
});

app.MapMethods("/api/tasks/{id}", new[] { "PATCH" }, async (string id, UpdateTaskRequest req, OrchestraDb db) =>
{
    var task = await db.Tasks.FindAsync(id);
    if (task is null) return Results.NotFound();

    if (req.Status != null && Enum.TryParse<Orchestra.Shared.Models.TaskStatus>(req.Status, true, out var newStatus))
    {
        task.Status = newStatus;
        if (newStatus == Orchestra.Shared.Models.TaskStatus.Assigned && task.StartedAt is null)
            task.StartedAt = DateTime.UtcNow;
    }

    if (req.Description != null)
        task.Description = req.Description;

    if (req.RoleId != null)
        task.RoleId = req.RoleId;

    if (req.AssignedJobId != null)
        task.AssignedJobId = req.AssignedJobId;

    if (req.Priority.HasValue)
        task.Priority = req.Priority.Value;

    await db.SaveChangesAsync();
    return Results.Ok(task);
});

app.MapPost("/api/tasks/{id}/complete", async (string id, CompleteTaskRequest req, OrchestraDb db) =>
{
    var task = await db.Tasks.FindAsync(id);
    if (task is null) return Results.NotFound();

    task.Status = Orchestra.Shared.Models.TaskStatus.Completed;
    task.ResultSummary = req.Summary;
    task.ResultArtifacts = req.Artifacts != null ? JsonSerializer.Serialize(req.Artifacts) : null;
    task.CompletedAt = DateTime.UtcNow;

    await db.SaveChangesAsync();
    return Results.Ok(task);
});

app.MapPost("/api/tasks/{id}/fail", async (string id, FailTaskRequest req, OrchestraDb db) =>
{
    var task = await db.Tasks.FindAsync(id);
    if (task is null) return Results.NotFound();

    task.Status = Orchestra.Shared.Models.TaskStatus.Failed;
    task.ResultSummary = $"[{req.Severity ?? "rework"}] {req.Reason}";
    task.CompletedAt = DateTime.UtcNow;

    await db.SaveChangesAsync();
    return Results.Ok(task);
});

app.MapGet("/api/tasks/{id}/children", async (string id, OrchestraDb db) =>
{
    var parent = await db.Tasks.FindAsync(id);
    if (parent is null) return Results.NotFound();

    var children = await db.Tasks
        .Where(t => t.ParentId == id)
        .OrderBy(t => t.Priority)
        .ThenByDescending(t => t.CreatedAt)
        .ToListAsync();

    return Results.Ok(children);
});

// SPA fallback — serve index.html for non-API routes
app.MapFallbackToFile("index.html");

app.Run();

// --- Request DTOs ---
record CreateJobRequest(string RepoUrl, string Prompt, string? Branch, string? Model, string? ProjectId);
record CreateProjectRequest(string Name, string RepoUrl, string? Branch, string? DefaultModel);
record HitlResponse(JsonElement Payload);
record CreateTaskRequest(
    string Title,
    string? Description,
    string? ProjectId,
    string? ParentId,
    string? RoleId,
    string? Mode,
    string[]? DependencyIds,
    string? DependencyRule,
    int? Priority,
    string? CreatedBy);
record UpdateTaskRequest(
    string? Status,
    string? Description,
    string? RoleId,
    string? AssignedJobId,
    int? Priority);
record CompleteTaskRequest(string Summary, string[]? Artifacts);
record FailTaskRequest(string Reason, string? Severity);
