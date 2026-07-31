using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Emits the scoping predicates for scoped queries, and builds the parameter set carrying them.
///
/// Every predicate this produces <b>leads with TenantId</b>, matching the leading column of every
/// composite index on a tenant-owned table (001_baseline.sql). That is not stylistic: a predicate
/// that filters on TenantId second still returns correct rows but scans, and the whole point of
/// denormalizing TenantId onto every table was to make the scoped read the fast read.
///
/// <para><b>Phase 6 added the row-level rules here rather than per repository</b>, so all six
/// repositories inherit visibility, shares, and grants at once. A hand-rolled <c>WHERE</c> in one
/// repository is how the six copies drift apart, and the drift is invisible until it leaks.</para>
///
/// <para><b>OR-precedence warning.</b> Every disjunction below is wrapped in its own parentheses and
/// the tenant term is <c>AND</c>-ed onto the outside of the whole group. Phase 5 nearly shipped a leak
/// by prefixing <c>TenantId = @x AND</c> onto a query whose tail was <c>(A AND B) OR C</c>, leaving
/// branch <c>C</c> unscoped. If you extend these predicates, parenthesise first and read it twice.</para>
/// </summary>
public static class ScopeSql
{
    /// <summary>Parameter name used for the tenant predicate. Never collides with an entity column name.</summary>
    public const string TenantParam = "ScopeTenantId";

    /// <summary>Parameter name for the acting principal in row-level rules.</summary>
    public const string PrincipalParam = "ScopePrincipalId";

    /// <summary>Parameter name for the job an agent's token is bound to. Null for every other caller.</summary>
    public const string BoundJobParam = "ScopeBoundJobId";

    /// <summary>
    /// The tenant predicate, optionally qualified by a table alias for joins.
    /// Returned bare (no <c>WHERE</c>/<c>AND</c>) so callers compose it explicitly.
    /// </summary>
    public static string Tenant(string? alias = null)
    {
        var prefix = Prefix(alias);
        return $"{prefix}{nameof(AccessScope.TenantId)} = @{TenantParam}";
    }

    /// <summary>The tenant predicate as a complete leading WHERE clause.</summary>
    public static string Where(string? alias = null) => "WHERE " + Tenant(alias);

    /// <summary>
    /// Parameters for a scoped query: the tenant, the acting principal, plus whatever the caller supplies.
    ///
    /// <para>The principal is added unconditionally — including as null for a <see cref="AccessScopeKind.System"/>
    /// scope, whose predicates never reference it. An unused scalar parameter is harmless; a predicate
    /// referencing a parameter that was not added is a runtime error, and this ordering makes the
    /// second case impossible.</para>
    /// </summary>
    public static DynamicParameters Params(AccessScope scope, object? extra = null)
    {
        ArgumentNullException.ThrowIfNull(scope);

        var p = extra is null ? new DynamicParameters() : new DynamicParameters(extra);
        p.Add(TenantParam, scope.TenantId);
        p.Add(PrincipalParam, scope.PrincipalId);
        // Added unconditionally, and null for everyone but an agent — same reasoning as the principal
        // above. `Jobs.Id = NULL` is never true, so the JobRead branch that references it is inert for
        // every other caller rather than conditionally absent from the SQL.
        p.Add(BoundJobParam, scope.BoundJobId);
        return p;
    }

    /// <summary>
    /// Stamps tenancy onto an entity about to be written. The tenant always comes from the scope —
    /// never from the entity — so a caller cannot write into a tenant it is not scoped to even by
    /// setting the field. The team is the entity's own when set (inherited from a parent), otherwise
    /// the scope's write team.
    /// </summary>
    public static (string TenantId, string TeamId) StampFor(AccessScope scope, string? entityTeamId)
    {
        ArgumentNullException.ThrowIfNull(scope);
        return (scope.TenantId, scope.ResolveWriteTeamId(entityTeamId));
    }

    // -------------------------------------------------------------------------------------------
    // Row-level readability (phase 6)
    //
    // Each of these degenerates to the bare tenant predicate for a System scope. That is what keeps
    // the Processor, the scheduler, and the reconcilers behaving exactly as they did in phase 5:
    // System bypasses *principal* checks and only those. It never bypasses the tenant predicate, and
    // there is no scope for which these return an unfiltered query.
    // -------------------------------------------------------------------------------------------

    /// <summary>
    /// Team membership is expressed as an <c>EXISTS</c> against <c>TeamMembers</c> rather than an
    /// <c>IN</c> over <see cref="AccessScope.TeamIds"/>.
    ///
    /// <para>Two reasons. It cannot go stale — a membership revoked mid-request takes effect on the next
    /// query rather than at the end of the request — and it needs no list parameter, so there is no
    /// empty-list expansion to reason about. <c>TeamIds</c> is still carried on the scope for the
    /// checks that happen outside SQL (write-team resolution, <c>GET /api/me</c>, endpoint role gates).</para>
    /// </summary>
    private static string MemberOfTeam(string teamExpression, string suffix) =>
        $"EXISTS (SELECT 1 FROM TeamMembers tm{suffix} " +
        $"WHERE tm{suffix}.TenantId = @{TenantParam} " +
        $"AND tm{suffix}.PrincipalId = @{PrincipalParam} " +
        $"AND tm{suffix}.TeamId = {teamExpression})";

    /// <summary>
    /// A project is readable when the caller created it, or it is team-visible and the caller is in the
    /// owning team, or the caller holds an explicit project grant, or the caller is an agent whose
    /// <c>AgentGrants</c> cover it.
    ///
    /// <para>The tenant-scope agent grant branch is what makes a cross-cutting audit agent maintainable:
    /// it matches projects created <i>after</i> the grant was issued, because it matches on scope type
    /// rather than on an enumerated id list.</para>
    /// </summary>
    /// <param name="alias">Required table alias for the Projects row being tested.</param>
    /// <param name="suffix">Disambiguates subquery aliases when this predicate is nested inside another.</param>
    public static string ProjectRead(AccessScope scope, string alias, string suffix = "")
    {
        ArgumentNullException.ThrowIfNull(scope);
        if (scope.IsSystem) return Tenant(alias);

        var a = Prefix(alias);
        return $"""
            {Tenant(alias)} AND (
                {a}Id = '{RootProject.Id}'
                OR {a}CreatedByPrincipalId = @{PrincipalParam}
                OR ({a}Visibility = '{Visibilities.Team}' AND {MemberOfTeam($"{a}TeamId", "p" + suffix)})
                OR EXISTS (SELECT 1 FROM ProjectGrants pg{suffix}
                           WHERE pg{suffix}.TenantId = @{TenantParam}
                             AND pg{suffix}.PrincipalId = @{PrincipalParam}
                             AND pg{suffix}.ProjectId = {a}Id)
                OR EXISTS (SELECT 1 FROM AgentGrants ag{suffix}
                           WHERE ag{suffix}.TenantId = @{TenantParam}
                             AND ag{suffix}.AgentPrincipalId = @{PrincipalParam}
                             AND (
                                   ag{suffix}.ScopeType = 'tenant'
                                OR (ag{suffix}.ScopeType = 'team' AND ag{suffix}.ScopeId = {a}TeamId)
                                OR (ag{suffix}.ScopeType = 'project' AND ag{suffix}.ScopeId = {a}Id)
                                 ))
            )
            """;
        // RootProject.Id is the sentinel project every tenant's un-projected tasks hang off. It carries
        // no repository and no content of its own, so treating it as tenant-readable is not a widening —
        // whereas excluding it would make a caller's *own* unscoped tasks unreadable to them.
    }

    /// <summary>
    /// A job — which includes a session, since a session is a <c>Jobs</c> row — is readable when the
    /// caller created it, holds a share on it, or passes its visibility test.
    ///
    /// <para><c>private</c> therefore means creator-plus-shares and nothing else, which is the whole
    /// point of the human-session default.</para>
    ///
    /// <para>The leading branch is the agent's own job. An agent's scope carries no teams, so without it
    /// a sandbox could not read the job it was minted for whenever a human started that job — the
    /// common case, since human-created jobs default to <c>private</c>. It reads one row, identified by
    /// a signed claim, and is null for every non-agent caller. See <see cref="AccessScope.BoundJobId"/>.</para>
    /// </summary>
    public static string JobRead(AccessScope scope, string alias, string suffix = "")
    {
        ArgumentNullException.ThrowIfNull(scope);
        if (scope.IsSystem) return Tenant(alias);

        var a = Prefix(alias);
        return $"""
            {Tenant(alias)} AND (
                {a}Id = @{BoundJobParam}
                OR {a}ActorId = @{PrincipalParam}
                OR EXISTS (SELECT 1 FROM SessionShares ss{suffix}
                           WHERE ss{suffix}.TenantId = @{TenantParam}
                             AND ss{suffix}.PrincipalId = @{PrincipalParam}
                             AND ss{suffix}.JobId = {a}Id)
                OR ({a}Visibility = '{Visibilities.Team}' AND {MemberOfTeam($"{a}TeamId", "j" + suffix)})
                OR ({a}Visibility = '{Visibilities.Project}' AND EXISTS (
                        SELECT 1 FROM Projects pj{suffix}
                        WHERE pj{suffix}.Id = {a}ProjectId
                          AND ({ProjectRead(scope, "pj" + suffix, "j" + suffix)})))
            )
            """;
    }

    /// <summary>
    /// A task is readable when the caller created it, is in its owning team, or can read its project.
    /// Tasks carry no <c>Visibility</c> column of their own: a task is work-graph structure rather than
    /// a transcript, and its privacy is the privacy of the project it belongs to.
    /// </summary>
    public static string TaskRead(AccessScope scope, string alias, string suffix = "")
    {
        ArgumentNullException.ThrowIfNull(scope);
        if (scope.IsSystem) return Tenant(alias);

        var a = Prefix(alias);
        return $"""
            {Tenant(alias)} AND (
                {a}ActorId = @{PrincipalParam}
                OR {MemberOfTeam($"{a}TeamId", "t" + suffix)}
                OR EXISTS (SELECT 1 FROM Projects pt{suffix}
                           WHERE pt{suffix}.Id = {a}ProjectId
                             AND ({ProjectRead(scope, "pt" + suffix, "t" + suffix)}))
            )
            """;
    }

    /// <summary>
    /// An event is readable exactly when its job is. Logs and event streams are transcript-equivalent,
    /// so they must not become a side channel around session privacy — that is a rule in the spec's
    /// permission table, and deriving it from <see cref="JobRead"/> is how it stays true when
    /// <see cref="JobRead"/> changes.
    /// </summary>
    public static string JobEventRead(AccessScope scope, string alias, string suffix = "")
    {
        ArgumentNullException.ThrowIfNull(scope);
        if (scope.IsSystem) return Tenant(alias);

        var a = Prefix(alias);
        return $"""
            {Tenant(alias)} AND EXISTS (
                SELECT 1 FROM Jobs je{suffix}
                WHERE je{suffix}.Id = {a}JobId
                  AND ({JobRead(scope, "je" + suffix, "e" + suffix)}))
            """;
    }

    /// <summary>
    /// A repo is readable when the caller is in the owning team, or can read a project the repo is
    /// linked to through <c>ProjectRepos</c>. The registry is a shared catalogue, so the second branch
    /// is the common one: a project grant carries read of the repos that project actually uses,
    /// without carrying read of the whole registry.
    /// </summary>
    public static string RepoRead(AccessScope scope, string alias, string suffix = "")
    {
        ArgumentNullException.ThrowIfNull(scope);
        if (scope.IsSystem) return Tenant(alias);

        var a = Prefix(alias);
        return $"""
            {Tenant(alias)} AND (
                {MemberOfTeam($"{a}TeamId", "r" + suffix)}
                OR EXISTS (SELECT 1 FROM ProjectRepos prr{suffix}
                           JOIN Projects pr{suffix}
                             ON pr{suffix}.Id = prr{suffix}.ProjectId
                            AND pr{suffix}.TenantId = prr{suffix}.TenantId
                           WHERE prr{suffix}.TenantId = @{TenantParam}
                             AND prr{suffix}.RepoId = {a}Id
                             AND ({ProjectRead(scope, "pr" + suffix, "r" + suffix)}))
            )
            """;
    }

    /// <summary>A readability predicate as a complete leading WHERE clause.</summary>
    public static string WhereProjectRead(AccessScope scope, string alias) => "WHERE " + ProjectRead(scope, alias);
    public static string WhereJobRead(AccessScope scope, string alias) => "WHERE " + JobRead(scope, alias);
    public static string WhereTaskRead(AccessScope scope, string alias) => "WHERE " + TaskRead(scope, alias);
    public static string WhereJobEventRead(AccessScope scope, string alias) => "WHERE " + JobEventRead(scope, alias);
    public static string WhereRepoRead(AccessScope scope, string alias) => "WHERE " + RepoRead(scope, alias);

    private static string Prefix(string? alias) =>
        string.IsNullOrEmpty(alias) ? "" : alias + ".";
}
