using Azure.Messaging.ServiceBus;
using Microsoft.AspNetCore.Mvc;
using Orchestra.Api.Identity;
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
            TaskRepository tasks,
            ICurrentPrincipal currentPrincipal,
            IAgentJobContext agentContext,
            SpendLimitEnforcer spendLimits,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (CapabilityGuard.Require(agentContext, Capabilities.SessionStart) is { } capError) return capError;

            // Same enforcement point as job creation: before a sandbox exists. A session is a Jobs
            // row, so it draws on exactly the same budget.
            var principalForCaps = await currentPrincipal.GetAsync(default);
            var actorId = agentContext.Current?.AgentPrincipalId ?? principalForCaps?.Principal.Id;
            if (await spendLimits.CheckAsync(scope, actorId) is { } breach)
                return SpendLimitEnforcer.ToResult(breach);

            // Repo resolution (web-portal-agent.md Phase W3/W4): RepoIds (registry) wins,
            // then the CLI's RepoUrl; neither = a repo-less session (no clone, no git
            // protocol, no PR — a plain chat agent on a sandbox). Multiple RepoIds =
            // multi-repo session: same work branch in every repo, one PR per changed repo.
            var repoUrl = req.RepoUrl ?? "";
            var credentialName = req.CredentialName;
            var repoSnapshot = new List<JobRepo>();
            if (req.RepoIds is { Length: > 0 })
            {
                var credentials = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var repoId in req.RepoIds.Distinct())
                {
                    var repo = await repos.GetByIdAsync(scope, repoId);
                    if (repo is null)
                        return Results.BadRequest(new ErrorResponse($"Unknown repo id '{repoId}'"));
                    repoSnapshot.Add(new JobRepo(repo.Name, repo.Url, req.Branch?.Trim() ?? "", repo.CredentialName, repo.Description));
                    if (!string.IsNullOrEmpty(repo.CredentialName)) credentials.Add(repo.CredentialName);
                }
                // v1 constraint (projects-and-repos.md): one credential per session —
                // sandbox auth is one PAT per provider env.
                if (credentials.Count > 1)
                    return Results.BadRequest(new ErrorResponse(
                        $"Selected repos use different credentials ({string.Join(", ", credentials)}) — multi-repo sessions currently need one shared credential"));
                repoUrl = repoSnapshot[0].Url;
                credentialName ??= credentials.FirstOrDefault() ?? repoSnapshot[0].CredentialName;
            }
            var hasRepo = !string.IsNullOrWhiteSpace(repoUrl);

            // Prompt may be empty: the worker starts in interactive wait mode and the
            // first follow-up becomes the opening message (lazy TUI sessions).
            // Sessions commit to their branch every turn — never the trunk.
            if (hasRepo && string.IsNullOrWhiteSpace(req.Branch))
                return Results.BadRequest(new ErrorResponse("branch is required for sessions with a repo"));
            if (hasRepo && RepoBranchResolver.IsDefaultBranch(req.Branch))
                return Results.BadRequest(new ErrorResponse("Sessions require an explicit non-default branch"));

            // Resolve the current principal for actor attribution (phase 5: will be required; phase 3: falls back gracefully).
            var principal = await currentPrincipal.GetAsync(default);

            // Synthetic task keeps the session attributable on the task board.
            var syntheticTask = new AgentTask
            {
                Title = req.Title ?? (hasRepo ? $"Remote session on {req.Branch}" : "Chat session (no repo)"),
                Description = "",
                ProjectId = string.IsNullOrEmpty(req.ProjectId) ? RootProject.Id : req.ProjectId,
                Mode = "interactive",
                ActorType = ActorTypes.User,
                ActorId = principal?.Principal.Id,
                Origin = Origins.Cli,
                CreatedBy = "remote-session",
                Status = TaskStatuses.Ready,
            };
            await tasks.CreateAsync(scope, syntheticTask);

            var session = new Job
            {
                TaskId = syntheticTask.Id,
                RepoUrl = repoUrl,
                Branch = hasRepo ? req.Branch!.Trim() : "",
                ReposJson = repoSnapshot.Count > 0
                    ? System.Text.Json.JsonSerializer.Serialize(repoSnapshot, JobRepo.JsonOptions)
                    : null,
                Prompt = req.Prompt ?? "",
                Model = req.Model ?? OrchestraDefaults.Model,
                ProjectId = req.ProjectId,
                CredentialName = credentialName,
                ActorType = ActorTypes.User,
                ActorId = principal?.Principal.Id,
                Origin = Origins.Cli,
                Status = JobStatuses.Queued,
                SessionKind = JobSessionKinds.Remote,
            };
            await jobs.CreateAsync(scope, session);

            syntheticTask.AssignedJobId = session.Id;
            syntheticTask.Status = TaskStatuses.Assigned;
            syntheticTask.StartedAt ??= DateTime.UtcNow;
            await tasks.UpdateAsync(scope, syntheticTask);
            await jobProjects.EnsureProjectForJobAsync(session);

            provisioner.StartProvisioning(session.Id);

            return Results.Created($"/api/sessions/{session.Id}", new SessionResponse(session));
        })
            .Produces<SessionResponse>(StatusCodes.Status201Created)
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest);

        app.MapGet("/api/sessions", async (JobRepository jobs, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var list = await jobs.ListOrderedAsync(scope, includeArchived: false);
            return Results.Ok(list.Where(JobSessionKinds.IsRemote).Select(s => new SessionResponse(s)));
        })
            .Produces<IEnumerable<SessionResponse>>();

        app.MapGet("/api/sessions/{id}", async (string id, JobRepository jobs, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var session = await GetSessionAsync(scope, id, jobs);
            return session is null ? Results.NotFound() : Results.Ok(new SessionResponse(session));
        })
            .Produces<SessionResponse>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapGet("/api/sessions/{id}/events", async (
            string id,
            string? since,
            JobRepository jobs,
            JobEventRepository events,
            IRequestScope scopes,
            HttpContext ctx) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null)
            {
                ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return;
            }

            if (await GetSessionAsync(scope, id, jobs) is null)
            {
                ctx.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }
            await JobEndpoints.StreamJobEventsAsync(ctx, scope, id, since, jobs, events);
        });

        // Persisted event history — attach replays this through the client-side
        // reducer before resuming live SSE (spec/openspecs/session-attach.md).
        app.MapGet("/api/sessions/{id}/event-log", async (
            string id,
            JobRepository jobs,
            JobEventRepository jobEvents,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (await GetSessionAsync(scope, id, jobs) is null) return Results.NotFound();
            var events = await jobEvents.GetByJobIdAsync(scope, id);
            return Results.Ok(events.Select(e => new JobEventLogEntryDto(
                e.Id, e.JobId, e.EventType, e.Data, e.CreatedAt)));
        })
            .Produces<IEnumerable<JobEventLogEntryDto>>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapPost("/api/sessions/{id}/follow-up", async (
            string id,
            SteerRequest req,
            [FromServices] ServiceBusClient? sbClient,
            JobRepository jobs,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (await GetSessionAsync(scope, id, jobs) is null) return Results.NotFound();
            return await JobEndpoints.SendJobCommandAsync(scope, id, new { type = "follow_up", text = req.Text, origin = req.Origin }, sbClient, jobs, "follow_up");
        });

        // Add a repo to a running session (web-portal-agent.md Phase W5). Registry-only:
        // the worker clones it at the next turn boundary and the agent is told about it.
        app.MapPost("/api/sessions/{id}/repos", async (
            string id,
            AddSessionRepoRequest req,
            JobRepository jobs,
            RepoRepository repos,
            [FromServices] ServiceBusClient? sbClient,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var session = await GetSessionAsync(scope, id, jobs);
            if (session is null) return Results.NotFound();
            if (string.IsNullOrWhiteSpace(session.Branch))
                return Results.BadRequest(new ErrorResponse("Can't add a repo to a repo-less session — start a session with a repo first."));
            if (string.IsNullOrWhiteSpace(req.RepoId))
                return Results.BadRequest(new ErrorResponse("repoId is required"));

            var repo = await repos.GetByIdAsync(scope, req.RepoId);
            if (repo is null)
                return Results.BadRequest(new ErrorResponse($"Unknown repo id '{req.RepoId}'"));

            var manifest = session.GetRepos();
            // Seed the original repo as the primary entry when converting a
            // single-repo session to multi-repo (its checkout stays where it is).
            if (manifest.Count == 0)
            {
                manifest.Add(new JobRepo(
                    RepoNameFromUrl(session.RepoUrl), session.RepoUrl, session.Branch,
                    session.CredentialName, null));
            }
            if (manifest.Any(r => string.Equals(r.Url, repo.Url, StringComparison.OrdinalIgnoreCase)))
                return Results.BadRequest(new ErrorResponse($"Repo '{repo.Name}' is already in this session."));

            // v1 credential constraint: the sandbox has one PAT per provider —
            // a new repo must be satisfiable by the session's existing credential.
            if (!string.IsNullOrEmpty(repo.CredentialName)
                && !string.IsNullOrEmpty(session.CredentialName)
                && !string.Equals(repo.CredentialName, session.CredentialName, StringComparison.OrdinalIgnoreCase))
            {
                return Results.BadRequest(new ErrorResponse(
                    $"Repo '{repo.Name}' uses credential '{repo.CredentialName}', but this session runs with '{session.CredentialName}'. Mid-session repo add currently needs the same credential."));
            }

            manifest.Add(new JobRepo(repo.Name, repo.Url, session.Branch, repo.CredentialName, repo.Description));
            session.SetRepos(manifest);
            await jobs.UpdateAsync(scope, session);

            // Tell the worker to clone it before the next turn.
            if (sbClient is not null)
            {
                try
                {
                    var sender = sbClient.CreateSender("job-commands");
                    await sender.SendMessagesAsync([
                        new ServiceBusMessage(System.Text.Json.JsonSerializer.Serialize(new
                        {
                            type = "add_repo",
                            name = repo.Name,
                            url = repo.Url,
                            branch = session.Branch,
                            description = repo.Description,
                        }))
                        {
                            ApplicationProperties = { ["jobId"] = id }
                        }
                    ]);
                    await sender.CloseAsync();
                }
                catch { /* best-effort — the manifest is persisted regardless */ }
            }

            return Results.Ok(new SessionResponse(session));
        })
            .Produces<SessionResponse>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status404NotFound);

        // End the session: worker gets a cancel, pushes its final state, and exits.
        app.MapDelete("/api/sessions/{id}", async (
            string id,
            JobRepository jobs,
            JobEventPublisher eventPublisher,
            [FromServices] ServiceBusClient? sbClient,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var session = await GetSessionAsync(scope, id, jobs);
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
            ILogger<Program> logger,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var session = await GetSessionAsync(scope, id, jobs);
            if (session is null) return Results.NotFound();

            if (string.IsNullOrWhiteSpace(session.RepoUrl))
                return Results.BadRequest(new ErrorResponse("This session has no repository — nothing to open a PR from."));

            // Multi-repo session: one PR per repo that pushed commits (Phase W4).
            if (session.GetRepos().Count > 1)
            {
                var repoResults = await prService.TryCreateForReposAsync(
                    session, jobs, jobEvents, req?.Title, req?.Description);
                var withPr = repoResults.Where(r => !string.IsNullOrEmpty(r.PrUrl)).ToList();
                if (withPr.Count == 0)
                    return Results.BadRequest(new ErrorResponse("No commits pushed in any repo of this session yet — nothing to open a PR from."));
                return Results.Ok(new CreatePrResponse(withPr[0].PrUrl!, null, null, false));
            }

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
    private static async Task<Job?> GetSessionAsync(AccessScope scope, string id, JobRepository jobs)
    {
        var record = await jobs.GetByIdAsync(scope, id);
        return record is not null && JobSessionKinds.IsRemote(record) ? record : null;
    }

    /// <summary>Slug for a repo not sourced from the registry (the original repo of a converted session).</summary>
    private static string RepoNameFromUrl(string url)
    {
        var trimmed = url.TrimEnd('/');
        var tail = trimmed[(trimmed.LastIndexOf('/') + 1)..];
        if (tail.EndsWith(".git", StringComparison.OrdinalIgnoreCase)) tail = tail[..^4];
        return string.IsNullOrWhiteSpace(tail) ? "repo" : tail;
    }
}
