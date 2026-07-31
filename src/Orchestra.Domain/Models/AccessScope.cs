namespace Orchestra.Domain.Models;

/// <summary>
/// What a scope is allowed to reach. <see cref="System"/> bypasses principal-level checks
/// (the Processor and scheduler have no HttpContext and act on behalf of the platform) but
/// <b>never</b> bypasses the tenant predicate — there is no tenant-less operation.
/// </summary>
public enum AccessScopeKind
{
    /// <summary>A human or agent principal acting for itself.</summary>
    Principal,

    /// <summary>Background machinery acting within one tenant: Processor, scheduler, reconcilers.</summary>
    System,
}

/// <summary>
/// The authorization context every repository call runs under.
///
/// This is a <b>parameter</b>, not an injected scoped service, and deliberately so: the Processor and
/// the worker share these repositories and have no <c>HttpContext</c> to resolve ambient state from.
/// Making it a required first parameter turns "someone forgot to scope this query" from a silent
/// cross-tenant leak into a compile error (invariant I-3).
///
/// <para><b>TenantId is non-nullable, including on <see cref="System"/>.</b> Invariant I-2: the tenant
/// predicate runs in both <c>shared</c> and <c>dedicated</c> mode; <c>dedicated</c> is not a bypass path.</para>
/// </summary>
public sealed record AccessScope
{
    private AccessScope(
        string tenantId,
        AccessScopeKind kind,
        string? principalId,
        IReadOnlyList<string> teamIds,
        string? writeTeamId,
        string? boundJobId = null)
    {
        if (string.IsNullOrWhiteSpace(tenantId))
            throw new ArgumentException("AccessScope requires a tenant. There is no tenant-less operation.", nameof(tenantId));

        TenantId = tenantId;
        Kind = kind;
        PrincipalId = principalId;
        TeamIds = teamIds;
        WriteTeamId = writeTeamId;
        BoundJobId = boundJobId;
    }

    /// <summary>The tenant every query is filtered to. Never read from a request (invariant I-1).</summary>
    public string TenantId { get; }

    public AccessScopeKind Kind { get; }

    /// <summary>The acting principal, or null for <see cref="System"/> scopes.</summary>
    public string? PrincipalId { get; }

    /// <summary>Teams the principal belongs to. Empty for <see cref="System"/> scopes, which need no team filter.</summary>
    public IReadOnlyList<string> TeamIds { get; }

    /// <summary>
    /// The team new rows are stamped with when the caller does not supply one explicitly.
    /// Null means the caller <i>must</i> set the entity's TeamId itself — which is the normal case for
    /// system-created rows that inherit their team from a parent entity (a job from its task, an event
    /// from its job).
    /// </summary>
    public string? WriteTeamId { get; }

    /// <summary>
    /// The job an agent's token is bound to, or null for every other caller.
    ///
    /// <para><b>Why this exists.</b> An agent's reach comes from <c>AgentGrants</c>, not team membership,
    /// so its scope carries no teams. That is correct — but it left an agent unable to read the very job
    /// it was minted for: a human-created job defaults to <c>private</c> (ADR-16 decision 7, keyed on
    /// <c>ActorType</c>), whose readable set is creator-plus-shares, and the agent is neither. Every
    /// sandbox running <c>orca job status</c> against a human-started job got a 404. Phases 5–6
    /// introduced that and it was never deployed; only running the stack surfaced it.</para>
    ///
    /// <para>This is not a widening. The token's <c>job_id</c> claim is signed by the API that minted it,
    /// so "may I read job X" is already settled by the credential itself — the sandbox cannot assert an
    /// arbitrary job id, which is the entire point of ADR-16 decision 10. It grants read of exactly one
    /// row, never a set, and it is null for humans and for <see cref="System"/> scopes.</para>
    /// </summary>
    public string? BoundJobId { get; }

    public bool IsSystem => Kind == AccessScopeKind.System;

    /// <summary>
    /// Platform machinery operating inside one tenant. Legitimate call sites are the Processor, the
    /// scheduler, reconcilers, and migrations — and a grep for this factory is the audit that keeps
    /// it that way.
    /// </summary>
    public static AccessScope System(string tenantId) =>
        new(tenantId, AccessScopeKind.System, principalId: null, teamIds: [], writeTeamId: null);

    /// <summary>As <see cref="System"/>, but stamping new rows with a known team.</summary>
    public static AccessScope SystemForTeam(string tenantId, string teamId) =>
        new(tenantId, AccessScopeKind.System, principalId: null, teamIds: [], writeTeamId: teamId);

    /// <summary>
    /// The system scope of an entity that has already been loaded.
    ///
    /// <para>Safe by construction: loading the entity required a scope for its tenant, so re-deriving one
    /// from it reaches no further than the caller already did. It is <b>not</b> a way to obtain a scope
    /// from an id — resolving an id to a tenant is <c>ISystemScopeFactory</c>'s job, and that distinction
    /// is what keeps this from becoming a bypass.</para>
    ///
    /// <para>This does widen principal → system, which is why it is limited to platform services acting
    /// on their own behalf (lifecycle, PR handling, summarization). It never widens the <i>tenant</i>,
    /// which is the boundary that matters.</para>
    /// </summary>
    public static AccessScope Of(ITenantOwned entity)
    {
        ArgumentNullException.ThrowIfNull(entity);

        if (string.IsNullOrWhiteSpace(entity.TenantId))
            throw new InvalidOperationException(
                $"{entity.GetType().Name} carries no tenant. It was constructed rather than loaded, or " +
                "loaded by a query that does not select TenantId — either way it cannot be a scope source.");

        return string.IsNullOrWhiteSpace(entity.TeamId)
            ? System(entity.TenantId)
            : SystemForTeam(entity.TenantId, entity.TeamId);
    }

    /// <summary>A human or agent principal acting for itself.</summary>
    public static AccessScope ForPrincipal(
        string tenantId,
        string principalId,
        IReadOnlyList<string>? teamIds = null,
        string? writeTeamId = null)
    {
        if (string.IsNullOrWhiteSpace(principalId))
            throw new ArgumentException("A principal scope requires a principal id.", nameof(principalId));

        var teams = teamIds ?? [];
        return new AccessScope(
            tenantId,
            AccessScopeKind.Principal,
            principalId,
            teams,
            writeTeamId ?? teams.FirstOrDefault());
    }

    /// <summary>
    /// An agent presenting a job-bound token. Distinct from <see cref="ForPrincipal"/> so that the job
    /// binding can only be set by the one caller with a signed claim to justify it — the API's
    /// request-scope resolver. See <see cref="BoundJobId"/>.
    /// </summary>
    public static AccessScope ForAgent(string tenantId, string agentPrincipalId, string boundJobId)
    {
        if (string.IsNullOrWhiteSpace(agentPrincipalId))
            throw new ArgumentException("An agent scope requires a principal id.", nameof(agentPrincipalId));
        if (string.IsNullOrWhiteSpace(boundJobId))
            throw new ArgumentException(
                "An agent scope requires the job its token is bound to. A token carrying no job binding is " +
                "refused at authentication and must never reach a scope.", nameof(boundJobId));

        return new AccessScope(
            tenantId,
            AccessScopeKind.Principal,
            agentPrincipalId,
            teamIds: [],
            writeTeamId: null,
            boundJobId: boundJobId);
    }

    /// <summary>
    /// The team a new row should carry, given whatever the caller already set on the entity.
    /// Throws rather than guessing: an unteamed row is unreachable through team-scoped reads, so a
    /// silent fallback here would create rows nobody can see.
    /// </summary>
    public string ResolveWriteTeamId(string? entityTeamId)
    {
        if (!string.IsNullOrWhiteSpace(entityTeamId)) return entityTeamId;
        if (!string.IsNullOrWhiteSpace(WriteTeamId)) return WriteTeamId;

        throw new InvalidOperationException(
            $"No team for a new row in tenant '{TenantId}'. Either set the entity's TeamId (inheriting it " +
            "from its parent) or use a scope carrying a WriteTeamId.");
    }
}
