using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Orchestra.Api.Identity;
using Orchestra.Api.Services;
using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Messaging;
using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Endpoints;

/// <summary>Task endpoints extracted verbatim from Program.cs (ADR-13 part 2).</summary>
public static class TaskEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapPost("/api/tasks", async (CreateTaskRequest req, TaskRepository tasks, ProjectRepository projects, JobRepository jobs, JobEventPublisher eventPublisher, ICurrentPrincipal currentPrincipal, IAgentJobContext agentContext, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            // Default deny: an agent may only create tasks if its identity holds task.create.
            if (CapabilityGuard.Require(agentContext, Capabilities.TaskCreate) is { } capError) return capError;

            var projectId = RootProject.Resolve(req.ProjectId);
            if (!RootProject.IsRoot(projectId))
            {
                var project = await projects.GetByIdAsync(scope, projectId);
                if (project is null)
                    return Results.BadRequest(new ErrorResponse($"Project not found: {projectId}"));
            }

            // Resolve the current principal for actor attribution (phase 5: will be required; phase 3: falls back gracefully).
            var principal = await currentPrincipal.GetAsync(default);

            // Debt D-3 paid: the originating job now comes from the token's signed job_id claim
            // instead of a CreatedBy="agent:{jobId}" string in the request body. Agents no longer
            // self-report their provenance.
            var provenance = TaskProvenance.Resolve(
                agentContext.Current, principal?.Principal.Id, req.Origin);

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
                ActorType = provenance.ActorType,
                ActorId = provenance.ActorId,
                TriggeredByJobId = provenance.TriggeredByJobId,
                Origin = provenance.Origin,
                CreatedBy = string.IsNullOrEmpty(req.CreatedBy) ? "dashboard" : req.CreatedBy,
                Status = (req.DependencyIds == null || req.DependencyIds.Length == 0)
                    ? TaskStatuses.Ready
                    : TaskStatuses.Pending,
            };
            await tasks.CreateAsync(scope, task);

            // Event-driven scheduler: auto-continue tasks born Ready get provisioned
            // by the Processor; wait-for-human tasks wait for run/approve.
            if (TaskStatuses.Is(task.Status, TaskStatuses.Ready)
                && task.Mode == "auto-continue"
                && eventPublisher.IsConfigured)
                await eventPublisher.PublishTaskScheduleAsync(task.Id, "task-created");

            Job? sourceJob = null;
            if (task.TriggeredByJobId is not null)
                sourceJob = await jobs.GetByIdAsync(scope, task.TriggeredByJobId);
            return Results.Created($"/api/tasks/{task.Id}", ToTaskDto(task, sourceJob));
        })
            .Produces<TaskDto>(StatusCodes.Status201Created)
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest);

        app.MapGet("/api/tasks", async (
            TaskRepository tasks,
            JobRepository jobs,
            string? projectId, string? status, string? roleId, string? parentId,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var list = (await tasks.ListAsync(scope, projectId, status, roleId, parentId)).ToList();

            var jobIds = list
                .SelectMany(t => new[] { t.TriggeredByJobId, t.AssignedJobId })
                .Where(id => id is not null)
                .Cast<string>()
                .Distinct();
            var jobMap = await jobs.GetByIdsAsync(scope, jobIds);
            return Results.Ok(list.Select(t =>
            {
                jobMap.TryGetValue(t.TriggeredByJobId ?? "", out var sourceJob);
                jobMap.TryGetValue(t.AssignedJobId ?? "", out var assignedJob);
                return ToTaskDto(t, sourceJob, assignedJob: assignedJob);
            }));
        })
            .Produces<IEnumerable<TaskDto>>();

        app.MapPost("/api/tasks/refresh-pr", async (
            TaskRepository tasks,
            JobRepository jobs,
            JobEventPublisher eventPublisher,
            string? projectId, string? status, string? roleId, string? parentId,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (!eventPublisher.IsConfigured)
                return Results.Problem("Service Bus not configured — cannot enqueue PR status checks.");

            var list = (await tasks.ListAsync(scope, projectId, status, roleId, parentId)).ToList();
            var enqueued = await TaskPrRefreshService.EnqueueStatusChecksAsync(list, jobs, eventPublisher);
            return Results.Accepted(value: new { enqueued });
        });

        app.MapGet("/api/tasks/{id}", async (
            string id,
            TaskRepository tasks,
            JobRepository jobs,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var task = await tasks.GetByIdAsync(scope, id);
            if (task is null) return Results.NotFound();

            var childrenCount = await tasks.CountChildrenAsync(scope, id);
            Job? sourceJob = null;
            Job? assignedJob = null;
            if (task.TriggeredByJobId is not null)
                sourceJob = await jobs.GetByIdAsync(scope, task.TriggeredByJobId);
            if (!string.IsNullOrEmpty(task.AssignedJobId))
                assignedJob = await jobs.GetByIdAsync(scope, task.AssignedJobId);
            return Results.Ok(ToTaskDto(task, sourceJob, childrenCount, assignedJob));
        })
            .Produces<TaskDto>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapPost("/api/tasks/{id}/refresh-pr", async (
            string id,
            TaskRepository tasks,
            JobRepository jobs,
            JobEventPublisher eventPublisher,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var task = await tasks.GetByIdAsync(scope, id);
            if (task is null) return Results.NotFound();
            var job = string.IsNullOrEmpty(task.AssignedJobId)
                ? null
                : await jobs.GetByIdAsync(scope, task.AssignedJobId);
            if (!TaskPrRefreshService.ShouldCheckPrForTask(task, job))
                return Results.BadRequest(new { error = "Task has no completed job with an open PR to check." });

            if (!eventPublisher.IsConfigured)
                return Results.Problem("Service Bus not configured — cannot enqueue PR status check.");

            var enqueued = await TaskPrRefreshService.EnqueueStatusChecksAsync([task], jobs, eventPublisher);
            return Results.Accepted(value: new { enqueued });
        });

        app.MapMethods("/api/tasks/{id}", new[] { "PATCH" }, async (string id, [FromBody] UpdateTaskRequest req, TaskRepository tasks, ProjectRepository projects, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var task = await tasks.GetByIdAsync(scope, id);
            if (task is null) return Results.NotFound();

            if (req.ProjectId != null && RootProject.Resolve(req.ProjectId) != task.ProjectId)
            {
                // Reassignment only while no job has snapshotted the old repo.
                if (!TaskStatuses.IsAny(task.Status, TaskStatuses.Pending, TaskStatuses.Ready, TaskStatuses.Failed))
                    return Results.BadRequest(new { error = $"Cannot move a task while status is {task.Status} — only Pending/Ready/Failed tasks can change project." });
                var newProjectId = RootProject.Resolve(req.ProjectId);
                if (!RootProject.IsRoot(newProjectId) && await projects.GetByIdAsync(scope, newProjectId) is null)
                    return Results.BadRequest(new { error = $"Project not found: {newProjectId}" });
                task.ProjectId = newProjectId;
            }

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

            await tasks.UpdateAsync(scope, task);
            return Results.Ok(task);
        });

        app.MapPost("/api/tasks/{id}/note", async (string id, NoteTaskRequest req, TaskRepository tasks, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var task = await tasks.GetByIdAsync(scope, id);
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

            await tasks.UpdateAsync(scope, task);
            return Results.Ok(task);
        });

        app.MapPost("/api/tasks/{id}/complete", async (string id, CompleteTaskRequest req, TaskRepository tasks, JobEventPublisher eventPublisher, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var task = await tasks.GetByIdAsync(scope, id);
            if (task is null) return Results.NotFound();
            task.Status = TaskStatuses.Completed;
            task.ResultSummary = req.Summary;
            task.ResultArtifacts = req.Artifacts != null ? JsonSerializer.Serialize(req.Artifacts) : null;
            task.CompletedAt = DateTime.UtcNow;
            await tasks.UpdateAsync(scope, task);
            await TaskLifecycle.UnlockDependentsAsync(tasks, scope, task.Id, eventPublisher);
            return Results.Ok(task);
        });

        app.MapPost("/api/tasks/{id}/fail", async (string id, FailTaskRequest req, TaskRepository tasks, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var task = await tasks.GetByIdAsync(scope, id);
            if (task is null) return Results.NotFound();
            task.Status = TaskStatuses.Failed;
            task.ResultSummary = $"[{req.Severity ?? "rework"}] {req.Reason}";
            task.CompletedAt = DateTime.UtcNow;
            await tasks.UpdateAsync(scope, task);
            return Results.Ok(task);
        });

        app.MapGet("/api/tasks/{id}/children", async (string id, TaskRepository tasks, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var parent = await tasks.GetByIdAsync(scope, id);
            if (parent is null) return Results.NotFound();
            return Results.Ok(await tasks.GetChildrenAsync(scope, id));
        });

        app.MapPost("/api/tasks/{id}/run", async (
            string id,
            RunTaskRequest? req,
            TaskRepository tasks,
            ProjectRepository projects,
            RepoRepository repos,
            JobRepository jobs,
            JobProjectService jobProjects,
            JobProvisioningService provisioner,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var task = await tasks.GetByIdAsync(scope, id);
            if (task is null) return Results.NotFound();

            var activeJob = await jobs.GetActiveByTaskIdAsync(scope, id);
            var (ok, error) = TaskJobService.ValidateCanRun(task, activeJob);
            if (!ok) return Results.Conflict(new { error });

            if (RootProject.IsRoot(task.ProjectId))
                return Results.BadRequest(new { error = "Task is unscoped — assign a repo project before running." });

            var project = await projects.GetByIdAsync(scope, task.ProjectId);
            if (project is null)
                return Results.BadRequest(new { error = "Project not found." });

            // Repo registry read-through: first repo of the project's set until
            // multi-repo jobs land (spec/openspecs/projects-and-repos.md Phase C).
            var repo = (await repos.GetForProjectAsync(scope, project.Id)).FirstOrDefault();
            if (repo is null && string.IsNullOrWhiteSpace(project.RepoUrl))
                return Results.BadRequest(new { error = "Project has no repos — link a repo to the project before running." });

            var job = TaskJobService.CreateJobFromTask(task, project, req?.Model, repo);
            await jobs.CreateAsync(scope, job);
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
                    await jobs.UpdateAsync(scope, job);
                    return Results.BadRequest(new { error = ex.Message, jobId = job.Id });
                }
            }

            task.Status = TaskStatuses.Assigned;
            task.AssignedJobId = job.Id;
            task.StartedAt ??= DateTime.UtcNow;
            task.CompletedAt = null;
            await tasks.UpdateAsync(scope, task);

            var eventsRepo = app.ServiceProvider.GetRequiredService<IServiceScopeFactory>();
            _ = Task.Run(async () =>
            {
                using var s = eventsRepo.CreateScope();
                await s.ServiceProvider.GetRequiredService<JobEventRepository>().AppendAsync(scope, new JobEvent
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
            if (task.TriggeredByJobId is not null)
                sourceJob = await jobs.GetByIdAsync(scope, task.TriggeredByJobId);

            return Results.Created($"/api/jobs/{job.Id}", new { job, task = ToTaskDto(task, sourceJob) });
        });

        app.MapPost("/api/tasks/{id}/approve", async (string id, TaskRepository tasks, JobEventPublisher eventPublisher, IAgentJobContext agentContext, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            // Approval is the human gate. An agent may only pass it if its identity explicitly holds
            // task.approve — an Engineer approving its own work is exactly what this prevents.
            if (CapabilityGuard.Require(agentContext, Capabilities.TaskApprove) is { } capError) return capError;

            var task = await tasks.GetByIdAsync(scope, id);
            if (task is null) return Results.NotFound();
            if (task.Status != TaskStatuses.WaitingHuman)
                return Results.BadRequest(new { error = "Task is not waiting for human approval." });

            task.Status = TaskStatuses.Ready;
            await tasks.UpdateAsync(scope, task);

            // Approval is the human gate — schedule regardless of task mode.
            if (eventPublisher.IsConfigured)
                await eventPublisher.PublishTaskScheduleAsync(task.Id, "human-approved", approved: true);

            return Results.Ok(task);
        });

        // Ops recovery: re-request scheduling for every Ready auto-continue task
        // (e.g. after lost messages or a scheduler outage).
        app.MapPost("/api/tasks/schedule-sweep", async (TaskRepository tasks, JobEventPublisher eventPublisher, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (!eventPublisher.IsConfigured)
                return Results.Problem("Service Bus not configured — scheduler unavailable.");

            var ready = (await tasks.ListAsync(scope, status: TaskStatuses.Ready))
                .Where(t => t.Mode == "auto-continue" && !RootProject.IsRoot(t.ProjectId))
                .ToList();
            foreach (var t in ready)
                await eventPublisher.PublishTaskScheduleAsync(t.Id, "sweep");
            return Results.Accepted(value: new { enqueued = ready.Count });
        });

        app.MapGet("/api/tasks/{id}/jobs", async (string id, TaskRepository tasks, JobRepository jobs, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (await tasks.GetByIdAsync(scope, id) is null) return Results.NotFound();
            return Results.Ok(await jobs.ListByTaskIdAsync(scope, id));
        });

        app.MapGet("/api/tasks/{id}/usage", async (string id, TaskRepository tasks, JobRepository jobs, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (await tasks.GetByIdAsync(scope, id) is null) return Results.NotFound();
            return Results.Ok(await jobs.GetUsageTotalsByTaskIdAsync(scope, id));
        })
            .Produces<JobUsageTotals>()
            .Produces(StatusCodes.Status404NotFound);
    }

    private static TaskDto ToTaskDto(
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
                assignedJob.PrProvider),
            task.ActorType,
            task.ActorId,
            task.TriggeredByJobId,
            task.Origin);

    private static string MergeTaskArtifacts(string? existing, string[] incoming)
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
}
