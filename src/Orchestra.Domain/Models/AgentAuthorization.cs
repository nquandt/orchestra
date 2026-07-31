namespace Orchestra.Domain.Models;

/// <summary>
/// The signed facts carried by a job-bound agent token. Every field here came from a validated
/// signature — in particular <see cref="JobId"/> is signed by the API at sandbox provision time,
/// not asserted by the sandbox.
///
/// Lives in Domain rather than the API so the authorization decisions built on it are pure,
/// directly testable functions rather than something reachable only through an HTTP handler.
/// </summary>
/// <param name="TenantId">Tenant the job belongs to.</param>
/// <param name="JobId">The job this token is bound to; a token minted for one job is useless against another.</param>
/// <param name="AgentPrincipalId">The agent identity's principal.</param>
/// <param name="Capabilities">The effective capability set resolved when the token was minted or last renewed.</param>
public record AgentJobIdentity(
    string TenantId,
    string JobId,
    string AgentPrincipalId,
    IReadOnlySet<string> Capabilities)
{
    /// <summary>Default deny: a capability absent from the token is refused.</summary>
    public bool Has(string capability) => Capabilities.Contains(capability);
}

/// <summary>Why a request was refused, or that it was allowed.</summary>
public enum AccessDecision
{
    Allowed,
    /// <summary>The agent identity does not hold the required capability.</summary>
    MissingCapability,
    /// <summary>The token is bound to a different job than the one being acted on.</summary>
    WrongJob,
}

/// <summary>
/// The pure authorization decisions behind the API's capability guard.
///
/// Capabilities concern verbs, not rows, so these compose with — and do not replace — the row-level
/// access scope phase 5 adds: an agent needs both <c>pr.open</c> AND read access to the project.
/// </summary>
public static class AgentAuthorization
{
    /// <summary>
    /// Default deny for agents. A human caller (null agent) is always allowed here, because the
    /// capability set describes agents only; humans are constrained by team membership and project
    /// role, which is phase 6's surface.
    /// </summary>
    public static AccessDecision RequireCapability(AgentJobIdentity? agent, string capability)
    {
        if (agent is null) return AccessDecision.Allowed;
        return agent.Has(capability) ? AccessDecision.Allowed : AccessDecision.MissingCapability;
    }

    /// <summary>
    /// A token minted for job A must be useless against job B. That binding is the point of signing
    /// the job id rather than trusting the sandbox's ORCA_JOB_ID.
    /// </summary>
    public static AccessDecision RequireJobBinding(AgentJobIdentity? agent, string jobId)
    {
        if (agent is null) return AccessDecision.Allowed;
        return string.Equals(agent.JobId, jobId, StringComparison.Ordinal)
            ? AccessDecision.Allowed
            : AccessDecision.WrongJob;
    }
}

/// <summary>The structured provenance to stamp on a newly created row.</summary>
/// <param name="ActorType">user | agent | system.</param>
/// <param name="ActorId">The principal that caused this row to exist.</param>
/// <param name="TriggeredByJobId">The job whose agent produced this row; null for human-created work.</param>
/// <param name="Origin">dashboard | cli | api | processor | agent.</param>
public record ResolvedProvenance(
    string ActorType,
    string? ActorId,
    string? TriggeredByJobId,
    string Origin);

/// <summary>
/// Determines who created a task, and from where.
///
/// Phase 3 removed the <c>"agent:{jobId}"</c> string from storage; phase 4 removes the last place it
/// was trusted. An agent's originating job now comes from the <c>job_id</c> claim on its job-bound
/// token — signed by the API when the sandbox was provisioned, not asserted by the sandbox in a
/// request body. A sandbox can no longer claim to be a different job than the one it is.
///
/// Kept as a pure function so the mapping is directly testable: this logic was lost once already
/// without any test noticing, and the symptom was silent — agent-created tasks simply rendered as
/// user-created with no source job.
/// </summary>
public static class TaskProvenance
{
    public static ResolvedProvenance Resolve(
        AgentJobIdentity? agent,
        string? userPrincipalId,
        string? requestedOrigin = null)
    {
        if (agent is not null)
        {
            return new ResolvedProvenance(
                ActorTypes.Agent,
                agent.AgentPrincipalId,
                agent.JobId,
                Origins.Agent);
        }

        return new ResolvedProvenance(
            ActorTypes.User,
            userPrincipalId,
            null,
            NormalizeOrigin(requestedOrigin));
    }

    /// <summary>
    /// Origin is a client hint with no authority attached — it distinguishes a dashboard click from
    /// a CLI invocation for humans. An unrecognised value falls back to <c>dashboard</c> rather than
    /// being stored verbatim, so the column stays a closed set.
    /// </summary>
    private static string NormalizeOrigin(string? requested) => requested?.Trim().ToLowerInvariant() switch
    {
        Origins.Cli => Origins.Cli,
        Origins.Api => Origins.Api,
        Origins.Dashboard => Origins.Dashboard,
        _ => Origins.Dashboard,
    };
}
