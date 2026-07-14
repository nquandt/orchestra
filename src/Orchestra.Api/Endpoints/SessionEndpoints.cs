using Azure.Messaging.ServiceBus;
using Microsoft.AspNetCore.Mvc;
using Orchestra.Api.Services;
using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Messaging;
using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Endpoints;

/// <summary>
/// Interactive remote sessions (spec/openspecs/remote-sessions.md).
///
/// Sessions are not jobs: jobs are autonomous runs, sessions are a developer's
/// live agent loop executing on a cloud sandbox. They share the execution
/// substrate (sandbox provisioning, Service Bus events/commands, event
/// persistence) — today a session is stored as a Jobs row with
/// SessionKind='remote', which is an implementation detail behind this surface.
/// </summary>
public static class SessionEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapPost("/api/sessions", async (
            CreateSessionRequest req,
            JobRepository jobs,
            JobProjectService jobProjects,
            JobProvisioningService provisioner,
            RepoRepository repos,
            TaskRepository tasks) =>
        {
            // Repo resolution (web-portal-agent.md Phase W3): RepoIds (registry) wins,
            // then the CLI's RepoUrl; neither = a repo-less session (no clone, no git
            // protocol, no PR — a plain chat agent on a sandbox).
            var repoUrl = req.RepoUrl ?? "";
            var credentialName = req.CredentialName;
            if (req.RepoIds is { Length: > 0 })
            {
                if (req.RepoIds.Length > 1)
                    return Results.BadRequest(new ErrorResponse("Multi-repo sessions are not supported yet — pass a single repoId"));
                var repo = await repos.GetByIdAsync(req.RepoIds[0]);
                if (repo is null)
                    return Results.BadRequest(new ErrorResponse($"Unknown repo id '{req.RepoIds[0]}'"));
                repoUrl = repo.Url;
                credentialName ??= repo.CredentialName;
            }
            var hasRepo = !string.IsNullOrWhiteSpace(repoUrl);

            // Prompt may be empty: the worker starts in interactive wait mode and the
            // first follow-up becomes the opening message (lazy TUI sessions).
            // Sessions commit to their branch every turn — never the trunk.
            if (hasRepo && string.IsNullOrWhiteSpace(req.Branch))
                return Results.BadRequest(new ErrorResponse("branch is required for sessions with a repo"));
            if (hasRepo && RepoBranchResolver.IsDefaultBranch(req.Branch))
                return Results.BadRequest(new ErrorResponse("Sessions require an explicit non-default branch"));

            // Synthetic task keeps the session attributable on the task board.
            var syntheticTask = new AgentTask
            {
                Title = req.Title ?? (hasRepo ? $"Remote session on {req.Branch}" : "Chat session (no repo)"),
                Description = "",
                ProjectId = string.IsNullOrEmpty(req.ProjectId) ? RootProject.Id : req.ProjectId,
                Mode = "interactive",
                CreatedBy = "remote-session",
                Status = TaskStatuses.Ready,
            };
            await tasks.CreateAsync(syntheticTask);

            var session = new Job
            {
                TaskId = syntheticTask.Id,
                RepoUrl = repoUrl,
                Branch = hasRepo ? req.Branch!.Trim() : "",
                Prompt = req.Prompt ?? "",
                Model = req.Model ?? OrchestraDefaults.Model,
                ProjectId = req.ProjectId,
                CredentialName = credentialName,
                Status = JobStatuses.Queued,
                SessionKind = JobSessionKinds.Remote,
            };
            await jobs.CreateAsync(session);

            syntheticTask.AssignedJobId = session.Id;
            syntheticTask.Status = TaskStatuses.Assigned;
            syntheticTask.StartedAt ??= DateTime.UtcNow;
            await tasks.UpdateAsync(syntheticTask);
            await jobProjects.EnsureProjectForJobAsync(session);

            provisioner.StartProvisioning(session.Id);

            return Results.Created($"/api/sessions/{session.Id}", new SessionResponse(session));
        })
            .Produces<SessionResponse>(StatusCodes.Status201Created)
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest);

        app.MapGet("/api/sessions", async (JobRepository jobs) =>
        {
            var list = await jobs.ListOrderedAsync(includeArchived: false);
            return list.Where(JobSessionKinds.IsRemote).Select(s => new SessionResponse(s));
        })
            .Produces<IEnumerable<SessionResponse>>();

        app.MapGet("/api/sessions/{id}", async (string id, JobRepository jobs) =>
        {
            var session = await GetSessionAsync(id, jobs);
            return session is null ? Results.NotFound() : Results.Ok(new SessionResponse(session));
        })
            .Produces<SessionResponse>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapGet("/api/sessions/{id}/events", async (
            string id,
            string? since,
            JobRepository jobs,
            JobEventRepository events,
            HttpContext ctx) =>
        {
            if (await GetSessionAsync(id, jobs) is null)
            {
                ctx.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }
            await JobEndpoints.StreamJobEventsAsync(ctx, id, since, jobs, events);
        });

        // Persisted event history — attach replays this through the client-side
        // reducer before resuming live SSE (spec/openspecs/session-attach.md).
        app.MapGet("/api/sessions/{id}/event-log", async (
            string id,
            JobRepository jobs,
            JobEventRepository jobEvents) =>
        {
            if (await GetSessionAsync(id, jobs) is null) return Results.NotFound();
            var events = await jobEvents.GetByJobIdAsync(id);
            return Results.Ok(events.Select(e => new JobEventLogEntryDto(
                e.Id, e.JobId, e.EventType, e.Data, e.CreatedAt)));
        })
            .Produces<IEnumerable<JobEventLogEntryDto>>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapPost("/api/sessions/{id}/follow-up", async (
            string id,
            SteerRequest req,
            [FromServices] ServiceBusClient? sbClient,
            JobRepository jobs) =>
        {
            if (await GetSessionAsync(id, jobs) is null) return Results.NotFound();
            return await JobEndpoints.SendJobCommandAsync(id, new { type = "follow_up", text = req.Text, origin = req.Origin }, sbClient, jobs, "follow_up");
        });

        // End the session: worker gets a cancel, pushes its final state, and exits.
        app.MapDelete("/api/sessions/{id}", async (
            string id,
            JobRepository jobs,
            JobEventPublisher eventPublisher,
            [FromServices] ServiceBusClient? sbClient) =>
        {
            var session = await GetSessionAsync(id, jobs);
            if (session is null) return Results.NotFound();

            var shouldSendCancelCommand = session.Status is JobStatuses.Running or JobStatuses.Paused or JobStatuses.WaitingHuman;
            if (shouldSendCancelCommand && sbClient is not null)
            {
                try
                {
                    var sender = sbClient.CreateSender("job-commands");
                    await sender.SendMessagesAsync([
                        new ServiceBusMessage(System.Text.Json.JsonSerializer.Serialize(new { type = "cancel" }))
                        {
                            ApplicationProperties = { ["jobId"] = id }
                        }
                    ]);
                    await sender.CloseAsync();
                }
                catch { /* best-effort only */ }
            }

            await eventPublisher.PublishAsync(
                jobId: session.Id,
                eventType: "job.cancelled",
                data: new { jobId = session.Id },
                ct: default);

            return Results.Ok(new SessionResponse(session));
        });

        // Sessions never auto-PR — this is the explicit /pr command.
        app.MapPost("/api/sessions/{id}/pr", async (
            string id,
            CreatePrRequest? req,
            JobRepository jobs,
            JobEventRepository jobEvents,
            TaskRepository tasks,
            JobPullRequestService prService,
            ILogger<Program> logger) =>
        {
            var session = await GetSessionAsync(id, jobs);
            if (session is null) return Results.NotFound();

            if (string.IsNullOrWhiteSpace(session.RepoUrl))
                return Results.BadRequest(new ErrorResponse("This session has no repository — nothing to open a PR from."));

            if (!string.IsNullOrEmpty(session.PrUrl))
                return Results.Ok(new CreatePrResponse(session.PrUrl, null, null, true));

            try
            {
                var result = await prService.TryCreateAsync(
                    session, jobs, jobEvents, tasks, req?.Title, req?.Description);
                if (result is null)
                    return Results.BadRequest(new ErrorResponse("No commits pushed on this session's branch yet — nothing to open a PR from."));

                return Results.Ok(new CreatePrResponse(result.Url, result.PrId, result.Provider, false));
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Failed to create PR for session {SessionId}", id);
                return Results.Problem(detail: ex.Message, title: "Pull request creation failed");
            }
        })
            .Produces<CreatePrResponse>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status404NotFound);
    }

    /// <summary>Resolve an id to a remote session; autonomous jobs are invisible here.</summary>
    private static async Task<Job?> GetSessionAsync(string id, JobRepository jobs)
    {
        var record = await jobs.GetByIdAsync(id);
        return record is not null && JobSessionKinds.IsRemote(record) ? record : null;
    }
}
