using System.Text.Json;
using Azure.Messaging.ServiceBus;
using Microsoft.AspNetCore.Mvc;
using Orchestra.Api.Identity;
using Orchestra.Api.Services;
using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Messaging;
using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Endpoints;

/// <summary>Job (and job-scoped PR) endpoints extracted verbatim from Program.cs (ADR-13 part 2).</summary>
public static class JobEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapGet("/api/jobs", async (
            JobRepository jobs,
            JobEventRepository jobEvents,
            TaskRepository tasks,
            JobReconcileService reconcile,
            IRequestScope scopes,
            bool includeArchived = false,
            bool includeSessions = false) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var list = (await jobs.ListOrderedAsync(scope, includeArchived: includeArchived)).ToList();
            if (!includeSessions)
                list = list.Where(j => !JobSessionKinds.IsRemote(j)).ToList();

            foreach (var job in list.Where(j =>
                         !string.IsNullOrEmpty(j.ContainerId)
                         && JobStatuses.Active.Any(s => JobStatuses.Is(j.Status, s))))
            {
                var events = await jobEvents.GetByJobIdAsync(scope, job.Id);
                await reconcile.TryReconcileAsync(job, events, jobs, tasks, jobEvents);
            }

            return Results.Ok((IEnumerable<Job>)list);
        })
            .Produces<IEnumerable<Job>>();

        app.MapGet("/api/jobs/{id}", async (
            string id,
            JobRepository jobs,
            JobEventRepository jobEvents,
            TaskRepository tasks,
            JobReconcileService reconcile,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var job = await jobs.GetByIdAsync(scope, id);
            if (job is null) return Results.NotFound();

            await reconcile.TryReconcileAsync(job, await jobEvents.GetByJobIdAsync(scope, id), jobs, tasks, jobEvents);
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
            JobPullRequestService prService,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var job = await jobs.GetByIdAsync(scope, id);
            if (job is null) return Results.NotFound();

            var events = await jobEvents.GetByJobIdAsync(scope, id);
            var result = await reconcile.TryReconcileWithAutoPrAsync(
                job, events, jobs, jobEvents, prService, tasks);

            return Results.Ok(new ReconcileResponse(
                result.Reconciled,
                result.Job,
                result.PullRequest?.Url ?? result.Job.PrUrl));
        })
            .Produces<ReconcileResponse>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapGet("/api/jobs/{id}/event-log", async (string id, JobRepository jobs, JobEventRepository jobEvents, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (await jobs.GetByIdAsync(scope, id) is null) return Results.NotFound();
            var events = await jobEvents.GetByJobIdAsync(scope, id);
            return Results.Ok(events.Select(e => new JobEventLogEntryDto(
                e.Id, e.JobId, e.EventType, e.Data, e.CreatedAt)));
        })
            .Produces<IEnumerable<JobEventLogEntryDto>>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapGet("/api/jobs/{id}/diagnostics", async (
            string id,
            JobRepository jobs,
            JobEventRepository jobEvents,
            TaskRepository tasks,
            JobReconcileService reconcile,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var job = await jobs.GetByIdAsync(scope, id);
            if (job is null) return Results.NotFound();

            var allEvents = await jobEvents.GetByJobIdAsync(scope, id);
            await reconcile.TryReconcileAsync(job, allEvents, jobs, tasks, jobEvents);

            var events = allEvents;
            var diag = JobDiagnostics.Analyze(job, events);
            return Results.Ok(diag);
        });

        app.MapPost("/api/jobs", async (
            CreateJobRequest req,
            JobRepository jobs,
            JobProjectService jobProjects,
            JobProvisioningService provisioner,
            TaskRepository tasks,
            ICurrentPrincipal currentPrincipal,
            IAgentJobContext agentContext,
            SpendLimitEnforcer spendLimits,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            // Jobs are autonomous runs; interactive remote sessions have their own
            // surface (ADR: sessions are not jobs — see spec/openspecs/remote-sessions.md).
            if (!string.IsNullOrEmpty(req.SessionKind))
                return Results.BadRequest(new { error = "Jobs are autonomous runs — create interactive sessions via POST /api/sessions" });

            if (CapabilityGuard.Require(agentContext, Capabilities.JobStart) is { } capError) return capError;

            // Resolve the current principal for actor attribution.
            var principal = await currentPrincipal.GetAsync(default);

            // Budget and rate caps are enforced BEFORE a sandbox is provisioned — refusing after
            // provisioning would already have spent the money the cap exists to protect. The check runs
            // under the caller's own scope: it reads only their tenant's spend.
            // Team-scoped limits are covered: CheckAsync falls back to scope.TeamIds. See its remarks
            // — omitting them here is what made team-scoped caps inert.
            var actorId = agentContext.Current?.AgentPrincipalId ?? principal?.Principal.Id;
            if (await spendLimits.CheckAsync(scope, actorId) is { } breach)
                return SpendLimitEnforcer.ToResult(breach);

            // Closed set, so rejected here. Harness is open and is not — see SessionEndpoints.
            if (!AgentModes.TryNormalize(req.AgentMode, out var agentMode))
                return Results.BadRequest(new ErrorResponse(
                    $"Unknown agent mode '{req.AgentMode}'. Valid modes: {string.Join(", ", AgentModes.All)}"));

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
                ActorType = ActorTypes.User,
                ActorId = principal?.Principal.Id,
                Origin = Origins.Dashboard,
                CreatedBy = "dashboard",
                Status = TaskStatuses.Ready,
            };
            await tasks.CreateAsync(scope, syntheticTask);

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
                ActorType = ActorTypes.User,
                ActorId = principal?.Principal.Id,
                Origin = Origins.Dashboard,
                Status = JobStatuses.Queued,
                Harness = string.IsNullOrWhiteSpace(req.Harness) ? null : req.Harness.Trim(),
                AgentMode = agentMode,
            };
            await jobs.CreateAsync(scope, job);

            // Backfill task linkage and mark as assigned.
            syntheticTask.AssignedJobId = job.Id;
            syntheticTask.Status = TaskStatuses.Assigned;
            syntheticTask.StartedAt ??= DateTime.UtcNow;
            await tasks.UpdateAsync(scope, syntheticTask);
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
                await jobs.UpdateAsync(scope, job);
                return Results.BadRequest(new { error = ex.Message, jobId = job.Id });
            }

            // Emit synthetic job.created event
            var eventsRepo = app.ServiceProvider.GetRequiredService<IServiceScopeFactory>();
            _ = Task.Run(async () =>
            {
                using var s = eventsRepo.CreateScope();
                await s.ServiceProvider.GetRequiredService<JobEventRepository>().AppendAsync(scope, new Orchestra.Domain.Models.JobEvent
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

        app.MapPost("/api/jobs/{id}/continue", async (
            string id,
            ContinueJobRequest? req,
            JobRepository jobs,
            JobEventRepository jobEvents,
            TaskRepository tasks,
            JobProjectService jobProjects,
            JobProvisioningService provisioner,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var source = await jobs.GetByIdAsync(scope, id);
            if (source is null) return Results.NotFound();

            var (ok, error) = JobContinuation.CanContinue(source);
            if (!ok) return Results.BadRequest(new ErrorResponse(error!));

            var events = (await jobEvents.GetByJobIdAsync(scope, id)).ToList();
            JobLifecycle.HydrateGitFromEvents(source, events);

            var workBranch = JobContinuation.ResolveWorkBranch(source);
            AgentTask? task = null;
            if (!string.IsNullOrEmpty(source.TaskId))
                task = await tasks.GetByIdAsync(scope, source.TaskId);

            var prompt = JobContinuation.BuildPrompt(source, task, events, req?.Prompt);
            var continued = JobContinuation.CreateContinuedJob(source, prompt, req?.Model, workBranch);
            await jobs.CreateAsync(scope, continued);
            await jobProjects.EnsureProjectForJobAsync(continued);

            if (task is not null)
            {
                task.Status = TaskStatuses.Assigned;
                task.AssignedJobId = continued.Id;
                task.CompletedAt = null;
                task.StartedAt ??= DateTime.UtcNow;
                await tasks.UpdateAsync(scope, task);
            }

            var eventsScope = app.ServiceProvider.GetRequiredService<IServiceScopeFactory>();
            _ = Task.Run(async () =>
            {
                using var s = eventsScope.CreateScope();
                var repo = s.ServiceProvider.GetRequiredService<JobEventRepository>();
                await repo.AppendAsync(scope, new JobEvent
                {
                    Id = Guid.NewGuid().ToString("N")[..12],
                    JobId = continued.Id,
                    EventType = "job.created",
                    Data = JsonSerializer.Serialize(new
                    {
                        jobId = continued.Id,
                        continuedFrom = source.Id,
                        workBranch,
                        taskId = continued.TaskId,
                    }),
                    CreatedAt = DateTime.UtcNow,
                });
            });

            provisioner.StartProvisioning(continued.Id);

            var responseTask = task ?? new AgentTask
            {
                Title = $"Continue job {source.Id}",
                Status = TaskStatuses.Assigned,
                ProjectId = continued.ProjectId,
            };

            return Results.Created(
                $"/api/jobs/{continued.Id}",
                new CreatedJobResponse(continued, responseTask));
        })
            .Produces<CreatedJobResponse>(StatusCodes.Status201Created)
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status404NotFound);

        app.MapDelete("/api/jobs/{id}", async (
            string id,
            JobRepository jobs,
            JobEventRepository jobEvents,
            TaskRepository tasks,
            ISandboxService sandbox,
            JobEventPublisher eventPublisher,
            ILogger<Program> logger,
            [FromServices] ServiceBusClient? sbClient,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var job = await jobs.GetByIdAsync(scope, id);
            if (job is null) return Results.NotFound();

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
                catch (Exception ex)
                {
                    logger.LogDebug(ex, "Best-effort cancel command failed for job {JobId}", id);
                }
            }

            // Do not rely on Processor queue depth for operator cancel — persist terminal
            // state immediately so tasks can be re-run and the UI reflects reality.
            if (job.Status is not (JobStatuses.Completed or JobStatuses.Failed or JobStatuses.Cancelled))
            {
                job.Status = JobStatuses.Cancelled;
                job.CompletedAt = DateTime.UtcNow;
                await jobs.UpdateAsync(scope, job);

                await jobEvents.AppendAsync(scope, new JobEvent
                {
                    JobId = job.Id,
                    EventType = "job.cancelled",
                    Data = JsonSerializer.Serialize(new { jobId = job.Id, source = "api" }),
                });

                if (!string.IsNullOrEmpty(job.TaskId))
                    await TaskLifecycle.SyncFromJobAsync(tasks, job, eventPublisher);
            }

            if (!string.IsNullOrEmpty(job.ContainerId))
            {
                try
                {
                    await sandbox.DeleteAsync(job.ContainerId);
                }
                catch (Exception ex)
                {
                    logger.LogWarning(ex, "Failed to delete sandbox {SandboxId} for cancelled job {JobId}",
                        job.ContainerId, job.Id);
                }
            }

            // Idempotent for Processor (already-cancelled jobs skip status update there).
            await eventPublisher.PublishAsync(
                jobId: job.Id,
                eventType: "job.cancelled",
                data: new { jobId = job.Id, source = "api-bus" },
                ct: default);

            return Results.Ok(job);
        });

        app.MapPost("/api/jobs/{id}/archive", async (string id, JobRepository jobs, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var job = await jobs.GetByIdAsync(scope, id);
            if (job is null) return Results.NotFound();

            if (job.Status is not (JobStatuses.Completed or JobStatuses.Failed or JobStatuses.Cancelled))
                return Results.BadRequest(new { error = "Only completed, failed, or cancelled jobs can be archived." });

            if (!job.IsArchived)
            {
                job.IsArchived = true;
                await jobs.SetArchivedAsync(scope, id, true);
            }

            return Results.Ok(job);
        });

        // --- Regenerate Summary for a completed job ---
        app.MapPost("/api/jobs/{id}/regenerate-summary", async (
            string id,
            JobRepository jobs,
            JobEventRepository events,
            JobSummarizer summarizer,
            ILogger<Program> logger,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var job = await jobs.GetByIdAsync(scope, id);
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
                    await jobs.UpdateAsync(scope, job);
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
            IRequestScope scopes,
            HttpContext ctx) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null)
            {
                ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return;
            }
            await StreamJobEventsAsync(ctx, scope, id, since, jobs, events);
        });

        // --- HITL + job commands (steer, follow-up, extension UI responses) ---
        app.MapPost("/api/jobs/{id}/hitl/respond", async (
            string id,
            HitlResponse req,
            [FromServices] ServiceBusClient? sbClient,
            JobRepository jobs,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();
            return await SendJobCommandAsync(scope, id, new { type = "hitl_response", payload = req.Payload }, sbClient, jobs, "hitl_response");
        });

        app.MapPost("/api/jobs/{id}/follow-up", async (
            string id,
            SteerRequest req,
            [FromServices] ServiceBusClient? sbClient,
            JobRepository jobs,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();
            return await SendJobCommandAsync(scope, id, new { type = "follow_up", text = req.Text, origin = req.Origin }, sbClient, jobs, "follow_up");
        });

        app.MapPost("/api/jobs/{id}/pr", async (
            string id,
            CreatePrRequest? req,
            JobRepository jobs,
            JobEventRepository jobEvents,
            TaskRepository tasks,
            JobPullRequestService prService,
            JobReconcileService reconcile,
            IAgentJobContext agentContext,
            ILogger<Program> logger,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (CapabilityGuard.RequireJobBinding(agentContext, id) is { } bindingError) return bindingError;
            if (CapabilityGuard.Require(agentContext, Capabilities.PrOpen) is { } capError) return capError;

            var job = await jobs.GetByIdAsync(scope, id);
            if (job is null) return Results.NotFound();

            if (!string.IsNullOrEmpty(job.PrUrl))
                return Results.Ok(new CreatePrResponse(job.PrUrl, null, null, true));

            // Remote sessions open PRs mid-session (/pr) — the branch is pushed at
            // every turn boundary, so a live session is fine. Autonomous jobs must
            // be terminal (or reconcilable) first.
            if (!JobSessionKinds.IsRemote(job)
                && job.Status is JobStatuses.Queued or JobStatuses.Provisioning or JobStatuses.Running)
            {
                var events = await jobEvents.GetByJobIdAsync(scope, id);
                var healed = await reconcile.TryReconcileAsync(job, events, jobs, tasks, jobEvents);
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

        app.MapPost("/api/jobs/{id}/pr/comment", async (
            string id,
            PrCommentRequest req,
            JobRepository jobs,
            PullRequestService prService,
            CredentialService creds,
            IAgentJobContext agentContext,
            ILogger<Program> logger,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            // The Reviewer role comments on the ENGINEER's job, so a reviewer's token is legitimately
            // bound to a different job than the one in the path. Capability is still required; the
            // job-binding check is not applicable to this endpoint.
            if (CapabilityGuard.Require(agentContext, Capabilities.PrComment) is { } capError) return capError;

            var job = await jobs.GetByIdAsync(scope, id);
            if (job is null) return Results.NotFound();

            if (string.IsNullOrWhiteSpace(req.Body))
                return Results.BadRequest(new ErrorResponse("Comment body is required."));

            if (!PrIdentity.HydrateFromUrl(job) || job.PrId is null)
                return Results.BadRequest(new ErrorResponse("Job has no pull request to comment on."));

            var credential = await creds.ResolveCredentialAsync(job.CredentialName, job.RepoUrl);
            if (credential is null)
                return Results.BadRequest(new ErrorResponse("No git credential configured for this job's repo."));

            try
            {
                await prService.PostPullRequestCommentAsync(job, credential, req.Body);
                return Results.Ok(new PrCommentResponse(job.PrUrl!));
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Failed to post PR comment for job {JobId}", id);
                return Results.Problem(detail: ex.Message, title: "Pull request comment failed");
            }
        })
            .Produces<PrCommentResponse>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status404NotFound);

        // --- Merge a job's pull request ---
        // The ONLY merge call site (spec/openspecs/access-control.md — "Merge authority").
        // pr.merge is what actually gates factory autonomy: everything else is recoverable, a bad
        // merge is not. It is a flat capability in v1 but explicitly provisional, so the decision
        // lives in MergeAuthority and the richer per-path/per-diff-size policy replaces it there
        // without touching this endpoint.
        app.MapPost("/api/jobs/{id}/pr/merge", async (
            string id,
            MergePrRequest? req,
            JobRepository jobs,
            PullRequestService prService,
            CredentialService creds,
            AuditRepository audit,
            IAgentJobContext agentContext,
            ICurrentPrincipal currentPrincipal,
            ILogger<Program> logger,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var job = await jobs.GetByIdAsync(scope, id);
            if (job is null) return Results.NotFound();

            if (MergeAuthority.Authorize(agentContext, job.ProjectId) is { } denied) return denied;

            if (!PrIdentity.HydrateFromUrl(job) || job.PrId is null)
                return Results.BadRequest(new ErrorResponse("Job has no pull request to merge."));

            var credential = await creds.ResolveCredentialAsync(job.CredentialName, job.RepoUrl);
            if (credential is null)
                return Results.BadRequest(new ErrorResponse("No git credential configured for this job's repo."));

            try
            {
                var mergeSha = await prService.MergePullRequestAsync(job, credential, req?.CommitMessage);

                // Every non-human merge is audited. This is the record that answers "who landed this,
                // and were they allowed to" long after the grant tables have moved on.
                if (MergeAuthority.IsNonHuman(agentContext))
                {
                    var agent = agentContext.Current!;
                    await audit.AppendAsync(scope, new AuditEvent
                    {
                        TenantId = agent.TenantId,
                        ActorType = ActorTypes.Agent,
                        ActorId = agent.AgentPrincipalId,
                        Action = AuditActions.NonHumanPrMerge,
                        SubjectType = AuditSubjectTypes.Job,
                        SubjectId = job.Id,
                        AfterJson = JsonSerializer.Serialize(new { job.PrUrl, job.PrId, mergeSha, agent.JobId }),
                        Origin = Origins.Agent,
                    });
                }

                job.PrStatus = "merged";
                await jobs.UpdateAsync(scope, job);

                return Results.Ok(new MergePrResponse(job.PrUrl!, mergeSha));
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Failed to merge PR for job {JobId}", id);
                return Results.Problem(detail: ex.Message, title: "Pull request merge failed");
            }
        })
            .Produces<MergePrResponse>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);

        // --- Job token self-renewal ---
        // The worker already runs an idle-timeout loop, so renewal hangs off that rather than
        // needing new machinery. Renewal RE-RESOLVES capabilities from the current identity, which
        // is what makes the 1h TTL the revocation mechanism rather than a tax: revoking a capability
        // or disabling an identity takes effect on every running job within one TTL, with no
        // revocation list to maintain.
        app.MapPost("/api/jobs/{id}/token", async (
            string id,
            JobRepository jobs,
            JobTokenService jobTokens,
            JobCapabilityResolver capabilities,
            IAgentJobContext agentContext,
            IConfiguration config,
            ILogger<Program> logger,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            // Renewal requires presenting a current, unexpired token bound to this same job. A human
            // token cannot mint agent credentials, and one job's token cannot renew another's.
            var agent = agentContext.Current;
            if (agent is null)
                return Results.Json(
                    new ErrorResponse("Job token renewal requires a current job-bound agent token."),
                    statusCode: StatusCodes.Status401Unauthorized);

            if (CapabilityGuard.RequireJobBinding(agentContext, id) is { } bindingError) return bindingError;

            var job = await jobs.GetByIdAsync(scope, id);
            if (job is null) return Results.NotFound();

            // Refused once the job reaches a terminal state or passes its idle deadline. A token that
            // actually expires means the session was already dead by the reaper's own rules, and the
            // sandbox is torn down rather than resurrected.
            if (JobStatuses.IsAny(job.Status, JobStatuses.Terminal))
                return Results.Json(
                    new ErrorResponse($"Job is terminal (status={job.Status}); token renewal refused."),
                    statusCode: StatusCodes.Status403Forbidden);

            var idleDeadline = ResolveIdleDeadline(job, config);
            if (idleDeadline is not null && DateTime.UtcNow > idleDeadline)
                return Results.Json(
                    new ErrorResponse($"Job passed its idle deadline at {idleDeadline:o}; token renewal refused."),
                    statusCode: StatusCodes.Status403Forbidden);

            if (!jobTokens.IsConfigured)
                return Results.Problem("Job token signing key is not configured.");

            var tenantId = job.TenantId ?? agent.TenantId;
            var resolved = await capabilities.ResolveAsync(AccessScope.Of(job), job);
            if (resolved is null)
                return Results.Json(
                    new ErrorResponse("No agent identity could be resolved for this job; token renewal refused."),
                    statusCode: StatusCodes.Status403Forbidden);

            var token = jobTokens.Mint(tenantId, job.Id, resolved.AgentPrincipalId, resolved.Capabilities);
            logger.LogInformation(
                "Renewed job token for job {JobId} as identity {Slug} with {Count} capabilities",
                job.Id, resolved.IdentitySlug, resolved.Capabilities.Count);

            return Results.Ok(new JobTokenResponse(
                token.Token,
                token.ExpiresAt,
                resolved.Capabilities.OrderBy(c => c, StringComparer.Ordinal).ToArray()));
        })
            .Produces<JobTokenResponse>()
            .Produces(StatusCodes.Status401Unauthorized)
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);

        // --- Steer running job (publishes to job-commands Service Bus queue) ---
        app.MapPost("/api/jobs/{id}/steer", async (
            string id,
            SteerRequest req,
            [FromServices] ServiceBusClient? sbClient,
            JobRepository jobs,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();
            return await SendJobCommandAsync(scope, id, new { type = "steer", text = req.Text, origin = req.Origin }, sbClient, jobs, "steer");
        });

        app.MapPost("/api/jobs/{id}/refresh-pr", async (
            string id,
            JobRepository jobs,
            JobEventPublisher eventPublisher,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var job = await jobs.GetByIdAsync(scope, id);
            if (job is null) return Results.NotFound();

            if (!await TaskPrRefreshService.EnqueueStatusCheckForJobAsync(job, jobs, eventPublisher))
            {
                if (!eventPublisher.IsConfigured)
                    return Results.Problem("Service Bus not configured — cannot enqueue PR status check.");
                return Results.BadRequest(new { error = "Job has no open PR to check." });
            }

            return Results.Accepted();
        });
    }

    /// <summary>SSE stream of persisted job events — shared by /api/jobs and /api/sessions.</summary>
    internal static async Task StreamJobEventsAsync(
        HttpContext ctx,
        AccessScope scope,
        string id,
        string? since,
        JobRepository jobs,
        JobEventRepository events)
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
            var latest = await events.GetByJobIdAsync(scope, id, null);
            lastId = latest.LastOrDefault()?.Id;
        }
        var noNewEventsSince = DateTime.UtcNow;

        try
        {
            while (!ct.IsCancellationRequested)
            {
                var newEvents = await events.GetByJobIdAsync(scope, id, lastId);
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

                var job = await jobs.GetByIdAsync(scope, id);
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
    }

    /// <summary>
    /// The point past which a job is considered idle-dead and its token must not be renewed.
    ///
    /// Mirrors the idle budget the sandbox itself is started with (see OrcaSandboxEnv /
    /// AcaSandboxService), measured from the last observed progress. Returns null when the job has
    /// not started yet — a queued job has not had the chance to be idle.
    /// </summary>
    private static DateTime? ResolveIdleDeadline(Job job, IConfiguration config)
    {
        var lastActivity = job.StartedAt ?? job.CreatedAt;
        if (job.StartedAt is null) return null;

        var key = JobSessionKinds.IsRemote(job)
            ? "Orchestra:RemoteSessionIdleTimeoutMs"
            : "Orchestra:JobWaitingHumanTimeoutMs";
        var fallbackMs = JobSessionKinds.IsRemote(job) ? 14_400_000 : 86_400_000;

        var idleMs = long.TryParse(config[key], out var configured) && configured > 0
            ? configured
            : fallbackMs;

        return lastActivity.AddMilliseconds(idleMs);
    }

    internal static async Task<IResult> SendJobCommandAsync(
        AccessScope scope,
        string id,
        object body,
        [FromServices] ServiceBusClient? sbClient,
        JobRepository jobs,
        string commandName)
    {
        var job = await jobs.GetByIdAsync(scope, id);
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
}
