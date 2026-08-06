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
            UserPreferencesRepository prefs,
            IConfiguration config,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (CapabilityGuard.Require(agentContext, Capabilities.SessionStart) is { } capError) return capError;

            // Same enforcement point as job creation: before a sandbox exists. A session is a Jobs
            // row, so it draws on exactly the same budget.
            var principalForCaps = await currentPrincipal.GetAsync(default);
            var actorId = agentContext.Current?.AgentPrincipalId ?? principalForCaps?.Principal.Id;
            // Team-scoped limits are covered by CheckAsync's fallback to scope.TeamIds.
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

            // Mode is validated here because it is a closed set with the same meaning in every
            // deployment. Harness deliberately is NOT: the API does not choose the worker image and
            // cannot know what it has installed, so an unknown id is stored and the worker fails the
            // job with the id named. Same asymmetry as Model.
            if (!AgentModes.TryNormalize(req.AgentMode, out var agentMode))
                return Results.BadRequest(new ErrorResponse(
                    $"Unknown agent mode '{req.AgentMode}'. Valid modes: {string.Join(", ", AgentModes.All)}"));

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

            var userPrefs = principal is null ? null : await prefs.GetAsync(principal.Principal.Id);
            var autoPush = userPrefs?.SessionAutoPush ?? PreferencesEndpoints.ResolveDeploymentAutoPush(config);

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
                // Resolved once, here, where the requesting human is known: their preference wins,
                // and the deployment default applies when they have expressed none. The Processor
                // provisions the sandbox later and cannot make this decision, and a preference
                // changed mid-session must not alter a session already running.
                AutoPush = autoPush,
                Harness = string.IsNullOrWhiteSpace(req.Harness) ? null : req.Harness.Trim(),
                AgentMode = agentMode,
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

        app.MapGet("/api/sessions/{id}", async (string id, SessionAuthorization auth, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var access = await auth.ResolveAsync(scope, id);
            return access.CanRead
                ? Results.Ok(new SessionResponse(access.Session!, access.Access.ToString().ToLowerInvariant()))
                : Results.NotFound();
        })
            .Produces<SessionResponse>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapGet("/api/sessions/{id}/events", async (
            string id,
            string? since,
            JobRepository jobs,
            JobEventRepository events,
            SessionAuthorization auth,
            IRequestScope scopes,
            HttpContext ctx) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null)
            {
                ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return;
            }

            // Authorized before the stream opens, never mid-stream. A viewer share is enough — watching
            // is exactly what a viewer share is for.
            if (!(await auth.ResolveAsync(scope, id)).CanRead)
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
            SessionAuthorization auth,
            JobEventRepository jobEvents,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (!(await auth.ResolveAsync(scope, id)).CanRead) return Results.NotFound();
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
            SessionAuthorization auth,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            // A viewer share reads and streams but never injects a turn — that separation is why
            // viewer and collaborator are distinct roles rather than a boolean.
            var access = await auth.ResolveAsync(scope, id);
            if (!access.CanRead) return Results.NotFound();
            if (!access.CanSteer) return Forbidden("follow up on");

            return await JobEndpoints.SendJobCommandAsync(scope, id, new { type = "follow_up", text = req.Text, origin = req.Origin }, sbClient, jobs, "follow_up");
        })
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);

        // Switch the agent's mode mid-session. Mirrors the follow-up command path exactly: the
        // running sandbox is the only thing that can apply it, so this is a Service Bus command,
        // not a write to Jobs.AgentMode — that column records what was asked for at creation, and
        // the transcript's harness.mode_changed records what actually happened.
        //
        // There is deliberately no matching harness switch. A harness is a process that is already
        // running; changing it would mean restarting the session and losing its history.
        app.MapPost("/api/sessions/{id}/mode", async (
            string id,
            SetSessionModeRequest req,
            [FromServices] ServiceBusClient? sbClient,
            JobRepository jobs,
            SessionAuthorization auth,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (!AgentModes.TryNormalize(req.Mode, out var mode) || mode is null)
                return Results.BadRequest(new ErrorResponse(
                    $"Unknown agent mode '{req.Mode}'. Valid modes: {string.Join(", ", AgentModes.All)}"));

            // Same split as follow-up: a viewer reads, a collaborator steers. Changing what the
            // agent is allowed to do is steering.
            var access = await auth.ResolveAsync(scope, id);
            if (!access.CanRead) return Results.NotFound();
            if (!access.CanSteer) return Forbidden("change the mode of");

            return await JobEndpoints.SendJobCommandAsync(scope, id, new { type = "set_mode", mode }, sbClient, jobs, "set_mode");
        })
            .Produces(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);

        // "Build": act on a plan published in `plan` mode without a new session — one
        // atomic command (switch to agent mode, then run the plan as the next turn)
        // rather than `/mode` + `/follow-up` fired separately, which would leave a window
        // where the mode switch lands but the follow-up call fails, silently stranding the
        // session in agent mode having never been told the plan.
        app.MapPost("/api/sessions/{id}/build-from-plan", async (
            string id,
            BuildFromPlanRequest req,
            [FromServices] ServiceBusClient? sbClient,
            JobRepository jobs,
            SessionAuthorization auth,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (req.Entries is null || req.Entries.Length == 0)
                return Results.BadRequest(new ErrorResponse("entries must be a non-empty array"));

            // Same split as follow-up and mode: a viewer reads, a collaborator steers.
            var access = await auth.ResolveAsync(scope, id);
            if (!access.CanRead) return Results.NotFound();
            if (!access.CanSteer) return Forbidden("build from the plan of");

            return await JobEndpoints.SendJobCommandAsync(scope, id,
                new { type = "build_from_plan", entries = req.Entries, fresh = req.Fresh, origin = req.Origin },
                sbClient, jobs, "build_from_plan");
        })
            .Produces(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);

        // Add a repo to a running session (web-portal-agent.md Phase W5). Registry-only:
        // the worker clones it at the next turn boundary and the agent is told about it.
        app.MapPost("/api/sessions/{id}/repos", async (
            string id,
            AddSessionRepoRequest req,
            JobRepository jobs,
            RepoRepository repos,
            [FromServices] ServiceBusClient? sbClient,
            SessionAuthorization auth,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var access = await auth.ResolveAsync(scope, id);
            if (!access.CanRead) return Results.NotFound();
            if (!access.CanSteer) return Forbidden("add a repo to");
            var session = access.Session!;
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
            SessionAuthorization auth,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            // Ending someone else's session is a steering verb: it destroys their work in progress.
            var access = await auth.ResolveAsync(scope, id);
            if (!access.CanRead) return Results.NotFound();
            if (!access.CanSteer) return Forbidden("end");
            var session = access.Session!;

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

        // Publish the work branch on request. Sessions do not push on their own unless
        // Orchestra:Sessions:AutoPush is enabled, so this is how work leaves a sandbox — and the
        // sandbox is deleted when the session ends, taking unpushed commits with it.
        app.MapPost("/api/sessions/{id}/push", async (
            string id,
            [FromServices] ServiceBusClient? sbClient,
            SessionAuthorization auth,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            // Pushing writes to a real remote under the session's credential, so it needs the same
            // authority as steering — a viewer must not be able to publish someone else's branch.
            var access = await auth.ResolveAsync(scope, id);
            if (!access.CanRead) return Results.NotFound();
            if (!access.CanSteer) return Forbidden("push");
            var session = access.Session!;

            if (session.Status is not (JobStatuses.Running or JobStatuses.Paused or JobStatuses.WaitingHuman))
                return Results.BadRequest(new ErrorResponse("This session is no longer running — its sandbox is gone, so there is nothing to push."));

            if (sbClient is null)
                return Results.BadRequest(new ErrorResponse("Service Bus is not configured — cannot reach the session's worker."));

            try
            {
                var sender = sbClient.CreateSender("job-commands");
                await sender.SendMessagesAsync([
                    new ServiceBusMessage(System.Text.Json.JsonSerializer.Serialize(new { type = "push_branch" }))
                    {
                        ApplicationProperties = { ["jobId"] = id }
                    }
                ]);
                await sender.CloseAsync();
            }
            catch (Exception ex)
            {
                return Results.BadRequest(new ErrorResponse($"Could not reach the session's worker: {ex.Message}"));
            }

            return Results.Ok(new SessionResponse(session));
        })
            .Produces<SessionResponse>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status404NotFound);

        // Read-only filesystem projection of the session's sandbox, for the web file explorer.
        //
        // Fire-and-forget on purpose. The worker answers with an `fs_result` event carrying this
        // `requestId`, which is persisted like any other event and replayed over the SSE stream the
        // caller is already subscribed to — so the correlation happens in the client, and the API
        // holds no per-request state. The alternative, awaiting the reply here, would pin the waiter
        // to one API instance and break the moment the deployment scales out.
        app.MapPost("/api/sessions/{id}/fs/request", async (
            string id,
            FsRequest req,
            [FromServices] ServiceBusClient? sbClient,
            SessionAuthorization auth,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            // Read authority, not steer: these commands only read, and a viewer share can already
            // read the transcript, which routinely contains the same file contents verbatim. Holding
            // the explorer to a higher bar than the transcript would protect nothing.
            var access = await auth.ResolveAsync(scope, id);
            if (!access.CanRead) return Results.NotFound();
            var session = access.Session!;

            if (!FsOps.IsKnown(req.Op))
                return Results.BadRequest(new ErrorResponse(
                    $"Unknown fs op '{req.Op}' — expected one of {string.Join(", ", FsOps.All)}."));

            // A request that will never be replied to leaves the browser waiting on a requestId
            // forever, so both unanswerable cases are refused here — but they are refused
            // *differently*, because they are not the same thing to the person reading the message.
            //
            // "Not started yet" and "already over" both mean no worker is listening. Collapsing them
            // told someone whose sandbox was still booting that it was "gone", which is the opposite
            // of true and reads as a broken feature rather than a slow one. This is the same
            // preparing-vs-ended distinction the session view's `phase` makes for the composer.
            if (session.Status is JobStatuses.Queued or JobStatuses.Provisioning)
                return Results.BadRequest(new ErrorResponse(
                    "This session's sandbox is still starting — its files are not readable yet. Try again in a moment."));

            if (session.Status is not (JobStatuses.Running or JobStatuses.Paused or JobStatuses.WaitingHuman))
                return Results.BadRequest(new ErrorResponse(
                    "This session is no longer running — its sandbox is gone, so its files cannot be browsed. " +
                    "The per-turn change summaries in the event log are still available."));

            if (sbClient is null)
                return Results.BadRequest(new ErrorResponse("Service Bus is not configured — cannot reach the session's worker."));

            var requestId = Guid.NewGuid().ToString("N")[..16];
            try
            {
                var sender = sbClient.CreateSender("job-commands");
                await sender.SendMessagesAsync([
                    new ServiceBusMessage(System.Text.Json.JsonSerializer.Serialize(new
                    {
                        type = req.Op,
                        requestId,
                        path = req.Path,
                        depth = req.Depth,
                    }))
                    {
                        ApplicationProperties = { ["jobId"] = id }
                    }
                ]);
                await sender.CloseAsync();
            }
            catch (Exception ex)
            {
                return Results.BadRequest(new ErrorResponse($"Could not reach the session's worker: {ex.Message}"));
            }

            return Results.Accepted($"/api/sessions/{id}/events", new FsRequestResponse(requestId, req.Op));
        })
            .Produces<FsRequestResponse>(StatusCodes.Status202Accepted)
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status404NotFound);

        // Sessions never auto-PR — this is the explicit /pr command.
        app.MapPost("/api/sessions/{id}/pr", async (
            string id,
            CreatePrRequest? req,
            JobRepository jobs,
            JobEventRepository jobEvents,
            TaskRepository tasks,
            JobPullRequestService prService,
            ILogger<Program> logger,
            SessionAuthorization auth,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var access = await auth.ResolveAsync(scope, id);
            if (!access.CanRead) return Results.NotFound();
            if (!access.CanSteer) return Forbidden("open a pull request from");
            var session = access.Session!;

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

        MapSharing(app);
    }

    /// <summary>
    /// Visibility and shares — the two ways a session reaches beyond its creator.
    ///
    /// <para>Both are <b>creator-only</b> (permission rules table). Not team admins, not project admins:
    /// a remote session is a person's working transcript, and the authority to expose it is not an
    /// administrative one. A team admin who needs the content can ask, or read the job's result.</para>
    /// </summary>
    private static void MapSharing(IEndpointRouteBuilder app)
    {
        app.MapPatch("/api/sessions/{id}", async (
            string id,
            UpdateSessionRequest req,
            JobRepository jobs,
            AuditRepository audit,
            SessionAuthorization auth,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var access = await auth.ResolveAsync(scope, id);
            if (!access.CanRead) return Results.NotFound();
            if (!access.IsOwner) return Forbidden("change the visibility of");

            var visibility = Visibilities.NormalizeForJob(req.Visibility);
            if (visibility is null)
                return Results.BadRequest(new ErrorResponse(
                    $"visibility must be one of: {string.Join(", ", Visibilities.ForJobs)}"));

            var before = access.Session!.Visibility;
            if (!await jobs.SetVisibilityAsync(scope, id, visibility)) return Results.NotFound();

            // Visibility is an authority change, so it is audited with before/after — "who could read
            // this at 14:00 last Tuesday" is not answerable from current state alone.
            await audit.AppendAsync(scope, new AuditEvent
            {
                ActorType = ActorTypes.User,
                ActorId = scope.PrincipalId,
                Action = AuditActions.SessionVisibilityChanged,
                SubjectType = AuditSubjectTypes.Job,
                SubjectId = id,
                BeforeJson = $"{{\"visibility\":\"{before}\"}}",
                AfterJson = $"{{\"visibility\":\"{visibility}\"}}",
                Origin = Origins.Api,
            });

            access.Session.Visibility = visibility;
            return Results.Ok(new SessionResponse(access.Session, access.Access.ToString().ToLowerInvariant()));
        })
            .Produces<SessionResponse>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);

        app.MapGet("/api/sessions/{id}/shares", async (
            string id,
            SessionShareRepository shares,
            SessionAuthorization auth,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var access = await auth.ResolveAsync(scope, id);
            if (!access.CanRead) return Results.NotFound();
            // Who else a session is shared with is the owner's business. A viewer learning the full
            // recipient list is a small leak, but it is a leak with no purpose.
            if (!access.IsOwner) return Forbidden("list the shares of");

            var list = await shares.ListForSessionAsync(scope, id);
            return Results.Ok(list.Select(s => new SessionShareDto(
                s.PrincipalId, s.Role, s.GrantedByPrincipalId, s.CreatedAt)));
        })
            .Produces<IEnumerable<SessionShareDto>>()
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);

        app.MapPost("/api/sessions/{id}/shares", async (
            string id,
            CreateSessionShareRequest req,
            SessionShareRepository shares,
            ProjectRepository projects,
            PrincipalRepository principals,
            AuditRepository audit,
            SessionAuthorization auth,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var access = await auth.ResolveAsync(scope, id);
            if (!access.CanRead) return Results.NotFound();
            if (!access.IsOwner) return Forbidden("share");

            var role = ShareRoles.Normalize(req.Role);
            if (role is null)
                return Results.BadRequest(new ErrorResponse(
                    $"role must be one of: {string.Join(", ", ShareRoles.All)}"));
            if (string.IsNullOrWhiteSpace(req.PrincipalId))
                return Results.BadRequest(new ErrorResponse("principalId is required"));
            if (req.PrincipalId == scope.PrincipalId)
                return Results.BadRequest(new ErrorResponse("You already own this session — sharing it with yourself does nothing."));

            // Same-tenant check. Principals are per-tenant rows, so an id from another tenant simply
            // does not resolve here — the share can never cross the boundary.
            if (await principals.GetByIdAsync(scope.TenantId, req.PrincipalId) is null)
                return Results.BadRequest(new ErrorResponse($"Unknown principal '{req.PrincipalId}' in this tenant."));

            // Grant-time half of the collaborator precondition (AQ-02). The use-time half is in
            // SessionAuthorization, and both are needed: this one gives the sharer an immediate, honest
            // error instead of a share that silently never works.
            if (ShareRoles.IsCollaborator(role) && !await GranteeHasProjectReadAsync(scope, access.Session!, req.PrincipalId, projects, principals))
                return Results.BadRequest(new ErrorResponse(
                    "A 'collaborator' share requires the grantee to already have read access to this session's project. " +
                    "Grant them the project first, or share as 'viewer'."));

            await shares.UpsertAsync(scope, id, req.PrincipalId, role, scope.PrincipalId);

            await audit.AppendAsync(scope, new AuditEvent
            {
                ActorType = ActorTypes.User,
                ActorId = scope.PrincipalId,
                Action = AuditActions.SessionShareIssued,
                SubjectType = AuditSubjectTypes.SessionShare,
                SubjectId = $"{id}:{req.PrincipalId}",
                AfterJson = $"{{\"role\":\"{role}\"}}",
                Origin = Origins.Api,
            });

            return Results.Ok(new SessionShareDto(req.PrincipalId, role, scope.PrincipalId, DateTime.UtcNow));
        })
            .Produces<SessionShareDto>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);

        app.MapDelete("/api/sessions/{id}/shares/{principalId}", async (
            string id,
            string principalId,
            SessionShareRepository shares,
            AuditRepository audit,
            SessionAuthorization auth,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var access = await auth.ResolveAsync(scope, id);
            if (!access.CanRead) return Results.NotFound();
            if (!access.IsOwner) return Forbidden("revoke shares on");

            if (!await shares.DeleteAsync(scope, id, principalId)) return Results.NotFound();

            await audit.AppendAsync(scope, new AuditEvent
            {
                ActorType = ActorTypes.User,
                ActorId = scope.PrincipalId,
                Action = AuditActions.SessionShareRevoked,
                SubjectType = AuditSubjectTypes.SessionShare,
                SubjectId = $"{id}:{principalId}",
                Origin = Origins.Api,
            });

            return Results.NoContent();
        })
            .Produces(StatusCodes.Status204NoContent)
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);
    }

    /// <summary>
    /// Whether the prospective grantee — not the caller — can read the session's project.
    ///
    /// <para>Evaluated through a scope built for <i>them</i>, because "can this other principal read
    /// this project" is not a question the sharer's own scope can answer. That scope is constructed
    /// from their real team memberships, so it grants nothing the grantee does not already have.</para>
    /// </summary>
    private static async Task<bool> GranteeHasProjectReadAsync(
        AccessScope scope, Job session, string granteePrincipalId,
        ProjectRepository projects, PrincipalRepository principals)
    {
        if (RootProject.IsRoot(session.ProjectId)) return true;

        var memberships = await principals.ListTeamMembershipsAsync(scope.TenantId, granteePrincipalId);
        var granteeScope = AccessScope.ForPrincipal(
            scope.TenantId,
            granteePrincipalId,
            teamIds: memberships.Select(m => m.TeamId).ToArray());

        return await projects.GetByIdAsync(granteeScope, session.ProjectId!) is not null;
    }

    /// <summary>
    /// 403, not 404: the caller demonstrably can read this session, so pretending it does not exist
    /// would be a lie they can already disprove. 404 is reserved for rows they cannot read at all.
    /// </summary>
    private static IResult Forbidden(string verb) =>
        Results.Json(
            new ErrorResponse($"You can read this session but not {verb} it. Ask its owner for a 'collaborator' share."),
            statusCode: StatusCodes.Status403Forbidden);

    /// <summary>Slug for a repo not sourced from the registry (the original repo of a converted session).</summary>
    private static string RepoNameFromUrl(string url)
    {
        var trimmed = url.TrimEnd('/');
        var tail = trimmed[(trimmed.LastIndexOf('/') + 1)..];
        if (tail.EndsWith(".git", StringComparison.OrdinalIgnoreCase)) tail = tail[..^4];
        return string.IsNullOrWhiteSpace(tail) ? "repo" : tail;
    }
}
