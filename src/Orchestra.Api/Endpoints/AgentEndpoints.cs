using Microsoft.Extensions.Configuration;
using Orchestra.Api.Identity;
using Orchestra.Api.Services;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Api.Endpoints;

/// <summary>
/// Agent identity, grant, and usage endpoints (spec/openspecs/access-control.md — "API").
/// </summary>
public static class AgentEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        // --- Declarative reconciliation ---
        // Called on repo sync, by the worker holding a job-bound token. Which project the repo
        // belongs to, and whether it is the tenant's central config repo, are BOTH determined here
        // rather than taken from the request — a repo that could assert either could declare
        // authority beyond itself, which is the whole property this mechanism exists to provide.
        app.MapPost("/api/agents/reconcile", async (
            ReconcileAgentsRequest req,
            AgentIdentityReconciler reconciler,
            JobRepository jobs,
            IAgentJobContext agentContext,
            ICurrentPrincipal currentPrincipal,
            IConfiguration config,
            ILogger<Program> logger) =>
        {
            if (string.IsNullOrWhiteSpace(req.RepoUrl))
                return Results.BadRequest(new ErrorResponse("RepoUrl is required."));

            var agent = agentContext.Current;
            var principal = agent is null ? await currentPrincipal.GetAsync(default) : null;

            var tenantId = agent?.TenantId ?? principal?.Tenant.Id;
            if (string.IsNullOrEmpty(tenantId))
                return Results.Json(
                    new ErrorResponse("Reconciliation requires an authenticated tenant context."),
                    statusCode: StatusCodes.Status401Unauthorized);

            // The one System scope in the request path, and deliberately so: reconciliation writes
            // agent identities on the platform's behalf, not the caller's, and its caller may be an
            // agent token whose own principal must not be the author of an authority change. The
            // caller is still constrained — the block above proves the job is working on this repo —
            // so this widens *what* is written, never *which tenant* it is written to.
            var scope = AccessScope.System(tenantId);

            // An agent may only reconcile from the repo its own job is working on. Without this, a
            // job in repo A could rewrite the identities declared by repo B.
            //
            // The project a project-scope declaration binds to also comes from the job, not the repo
            // registry: repos are shared across projects (projects reference repos, they do not own
            // them), so the repo alone does not name a project. The job does.
            string? projectId = null;
            if (agent is not null)
            {
                var job = await jobs.GetByIdAsync(scope, agent.JobId);
                if (job is null)
                    return Results.Json(
                        new ErrorResponse("The job this token is bound to no longer exists."),
                        statusCode: StatusCodes.Status403Forbidden);

                var jobRepos = job.GetRepos().Select(r => r.Url).Append(job.RepoUrl);
                if (!jobRepos.Any(url => !string.IsNullOrEmpty(url) && AgentSourceRef.SameRepo(url, req.RepoUrl)))
                    return Results.Json(
                        new ErrorResponse($"This job is not working on '{req.RepoUrl}' — reconciliation refused."),
                        statusCode: StatusCodes.Status403Forbidden);

                projectId = job.ProjectId;
            }

            // TODO(phase 7): the central config repo is per-tenant on the shared host. In dedicated
            // mode there is exactly one tenant, so a single configured value is correct today. It
            // must become a per-tenant lookup before the shared host ships, or every tenant would
            // share one authority-declaring repo.
            var centralConfigRepo = config["Orchestra:Tenancy:CentralConfigRepoUrl"];
            var isCentralConfigRepo = !string.IsNullOrWhiteSpace(centralConfigRepo)
                && AgentSourceRef.SameRepo(centralConfigRepo, req.RepoUrl);

            var origin = new DeclarationOrigin(
                RepoUrl: req.RepoUrl,
                ProjectId: projectId,
                IsCentralConfigRepo: isCentralConfigRepo,
                CommitSha: req.CommitSha);

            var declarations = (req.Declarations ?? [])
                .Select(d => new AgentIdentityDeclaration
                {
                    Slug = d.Id,
                    Name = d.Name ?? d.Id,
                    Scope = d.Scope,
                    Role = d.Role,
                    Capabilities = d.Capabilities?.ToList() ?? [],
                    TeamId = d.TeamId,
                    SourcePath = d.SourcePath ?? $".orchestra/agents/{d.Id}.md",
                    PeriodDays = d.PeriodDays,
                    LimitUsd = d.LimitUsd,
                    MaxJobsPerDay = d.MaxJobsPerDay,
                    MaxConcurrentJobs = d.MaxConcurrentJobs,
                    MaxTokensPerMinute = d.MaxTokensPerMinute,
                })
                .ToList();

            var result = await reconciler.ReconcileAsync(
                scope, origin, declarations, principal?.Principal.Id);

            logger.LogInformation(
                "Reconciled {Count} agent declarations from {RepoUrl}: {Created} created, {Updated} updated, {Disabled} disabled, {Warnings} warnings",
                declarations.Count, req.RepoUrl,
                result.Created.Count, result.Updated.Count, result.Disabled.Count, result.Warnings.Count);

            return Results.Ok(new ReconcileAgentsResponse(
                [.. result.Created], [.. result.Updated], [.. result.Disabled], [.. result.Warnings]));
        })
            .Produces<ReconcileAgentsResponse>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status401Unauthorized)
            .Produces(StatusCodes.Status403Forbidden);

        // --- List agent identities ---
        app.MapGet("/api/agents", async (
            AgentIdentityRepository identities,
            ICurrentPrincipal currentPrincipal) =>
        {
            var principal = await currentPrincipal.GetAsync(default);
            if (principal is null) return Results.Unauthorized();
            var scope = AccessScope.ForPrincipal(principal.Tenant.Id, principal.Principal.Id);

            var list = await identities.ListAsync(scope);
            return Results.Ok(list.Select(ToDto));
        })
            .Produces<IEnumerable<AgentIdentityDto>>()
            .Produces(StatusCodes.Status401Unauthorized);

        // --- Get one agent identity ---
        app.MapGet("/api/agents/{id}", async (
            string id,
            AgentIdentityRepository identities,
            ICurrentPrincipal currentPrincipal) =>
        {
            var principal = await currentPrincipal.GetAsync(default);
            if (principal is null) return Results.Unauthorized();
            var scope = AccessScope.ForPrincipal(principal.Tenant.Id, principal.Principal.Id);

            var identity = await identities.GetByPrincipalIdAsync(scope, id)
                ?? await identities.GetBySlugAsync(scope, id);
            return identity is null ? Results.NotFound() : Results.Ok(ToDto(identity));
        })
            .Produces<AgentIdentityDto>()
            .Produces(StatusCodes.Status401Unauthorized)
            .Produces(StatusCodes.Status404NotFound);

        // --- Agent grants ---
        app.MapGet("/api/agents/{id}/grants", async (
            string id,
            AgentIdentityRepository identities,
            ICurrentPrincipal currentPrincipal) =>
        {
            var principal = await currentPrincipal.GetAsync(default);
            if (principal is null) return Results.Unauthorized();
            var scope = AccessScope.ForPrincipal(principal.Tenant.Id, principal.Principal.Id);

            var identity = await identities.GetByPrincipalIdAsync(scope, id)
                ?? await identities.GetBySlugAsync(scope, id);
            if (identity is null) return Results.NotFound();

            return Results.Ok(await identities.ListGrantsAsync(scope, identity.PrincipalId));
        })
            .Produces<IEnumerable<AgentGrant>>()
            .Produces(StatusCodes.Status401Unauthorized)
            .Produces(StatusCodes.Status404NotFound);

        // --- Rolling spend against limits ---
        app.MapGet("/api/agents/{id}/usage", async (
            string id,
            AgentIdentityRepository identities,
            JobRepository jobs,
            ICurrentPrincipal currentPrincipal) =>
        {
            var principal = await currentPrincipal.GetAsync(default);
            if (principal is null) return Results.Unauthorized();
            var scope = AccessScope.ForPrincipal(principal.Tenant.Id, principal.Principal.Id);

            var tenantId = principal.Tenant.Id;
            var identity = await identities.GetByPrincipalIdAsync(scope, id)
                ?? await identities.GetBySlugAsync(scope, id);
            if (identity is null) return Results.NotFound();

            var limits = (await identities.ListApplicableAsync(scope, identity.PrincipalId)).ToList();
            var periodDays = limits
                .Where(l => l.SubjectType == SpendSubjectTypes.Principal)
                .Select(l => l.PeriodDays)
                .DefaultIfEmpty(30)
                .Max();

            var now = DateTime.UtcNow;
            var spent = await jobs.SumCostByActorAsync(scope, identity.PrincipalId, now.AddDays(-periodDays));
            var active = await jobs.CountActiveByActorAsync(scope, identity.PrincipalId);
            var last24h = await jobs.CountByActorSinceAsync(scope, identity.PrincipalId, now.AddDays(-1));

            return Results.Ok(new AgentUsageResponse(
                identity.PrincipalId,
                identity.Slug,
                spent,
                active,
                last24h,
                [.. limits.Select(l => new AgentLimitDto(
                    l.SubjectType, l.PeriodDays, l.LimitUsd, l.MaxJobsPerDay, l.MaxConcurrentJobs, l.MaxTokensPerMinute))]));
        })
            .Produces<AgentUsageResponse>()
            .Produces(StatusCodes.Status401Unauthorized)
            .Produces(StatusCodes.Status404NotFound);
    }

    private static AgentIdentityDto ToDto(AgentIdentity identity) => new(
        identity.PrincipalId,
        identity.Slug,
        identity.OwnerTeamId,
        identity.Source,
        identity.SourceRef,
        [.. identity.GetCapabilities().OrderBy(c => c, StringComparer.Ordinal)],
        identity.Enabled,
        identity.CreatedAt);
}
