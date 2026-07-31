using Orchestra.Domain.Models;

namespace Orchestra.Api.Identity;

/// <summary>
/// Endpoint-level capability enforcement (spec/openspecs/access-control.md — "Governance").
///
/// Capabilities concern verbs, not rows, so they are checked here and compose with the row-level
/// access scope phase 5 adds: an agent needs both <c>pr.open</c> AND read access to the project.
///
/// Human requests are not capability-checked — capabilities exist to constrain agents. Humans are
/// constrained by team membership and project role, which is phase 6's surface.
/// </summary>
public static class CapabilityGuard
{
    /// <summary>
    /// Requires a capability of the caller. Returns null when the call may proceed, or the result to
    /// return when it may not.
    ///
    /// Default deny for agents: a capability absent from the token is refused with 403. A human
    /// caller passes, because the token's capability set only describes agents.
    /// </summary>
    public static IResult? Require(IAgentJobContext agentContext, string capability)
    {
        if (AgentAuthorization.RequireCapability(agentContext.Current, capability) == AccessDecision.Allowed)
            return null;

        return Results.Json(
            new ErrorResponse(
                $"This agent identity does not hold the '{capability}' capability. " +
                "Capabilities are declared in the agent's identity block and are default-deny."),
            statusCode: StatusCodes.Status403Forbidden);
    }

    /// <summary>
    /// Requires that an agent token presented for this request is bound to the job it is acting on.
    ///
    /// A token minted for job A must be useless against job B — that binding is the point of signing
    /// the job id rather than trusting <c>ORCA_JOB_ID</c>. Returns null when the call may proceed.
    /// </summary>
    public static IResult? RequireJobBinding(IAgentJobContext agentContext, string jobId)
    {
        var agent = agentContext.Current;
        if (AgentAuthorization.RequireJobBinding(agent, jobId) == AccessDecision.Allowed)
            return null;

        // 403 rather than 404: the caller proved a valid identity, and the job's existence is not
        // the secret being protected here — its own token already names a job.
        return Results.Json(
            new ErrorResponse(
                $"This token is bound to job '{agent!.JobId}' and cannot act on job '{jobId}'."),
            statusCode: StatusCodes.Status403Forbidden);
    }
}

/// <summary>
/// The single call site for merge authority (spec/openspecs/access-control.md — "Merge authority").
///
/// <c>pr.merge</c> is the capability that actually gates factory autonomy: everything else is
/// recoverable, a bad merge is not. It ships as a flat grant in v1 but is explicitly provisional —
/// the real question is per-project, per-path, and per-diff-size ("this agent may land dependency
/// bumps under /deps but not touch /infra").
///
/// <b>Route every merge through here.</b> Keeping the decision in one place is what lets a richer
/// policy replace the boolean without touching every endpoint. The extra parameters below are
/// already accepted and deliberately unused by the v1 rule, so that adding path- or size-sensitive
/// policy is a change to this method rather than a change to its callers.
/// </summary>
public static class MergeAuthority
{
    /// <param name="agentContext">The calling agent, if any.</param>
    /// <param name="projectId">Reserved for per-project policy (v1: unused).</param>
    /// <param name="changedPaths">Reserved for per-path policy (v1: unused).</param>
    /// <param name="changedLineCount">Reserved for per-diff-size policy (v1: unused).</param>
    /// <returns>Null when the merge may proceed; otherwise the result to return.</returns>
    public static IResult? Authorize(
        IAgentJobContext agentContext,
        string? projectId = null,
        IReadOnlyCollection<string>? changedPaths = null,
        int? changedLineCount = null)
        => CapabilityGuard.Require(agentContext, Capabilities.PrMerge);

    /// <summary>
    /// True when the merge is being performed by a non-human principal, which the spec requires be
    /// audited every time (AuditActions.NonHumanPrMerge).
    /// </summary>
    public static bool IsNonHuman(IAgentJobContext agentContext) => agentContext.IsAgent;
}
