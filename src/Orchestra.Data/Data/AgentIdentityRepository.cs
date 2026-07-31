using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Agent identities, their grants, and their spend limits.
///
/// Every query leads with TenantId. Declared identities that disappear from a repo are disabled
/// here, never deleted — their audit trail and job history must survive the declaration.
/// </summary>
public class AgentIdentityRepository
{
    private readonly IDbConnectionFactory _factory;

    public AgentIdentityRepository(IDbConnectionFactory factory) => _factory = factory;

    // ---------------------------------------------------------------------
    // Identities
    // ---------------------------------------------------------------------

    public async Task<AgentIdentity?> GetByPrincipalIdAsync(AccessScope scope, string principalId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<AgentIdentity>("""
            SELECT * FROM AgentIdentities WHERE TenantId = @TenantId AND PrincipalId = @PrincipalId
            """, new { TenantId = scope.TenantId, PrincipalId = principalId });
    }

    public async Task<AgentIdentity?> GetBySlugAsync(AccessScope scope, string slug)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<AgentIdentity>("""
            SELECT * FROM AgentIdentities WHERE TenantId = @TenantId AND Slug = @Slug
            """, new { TenantId = scope.TenantId, Slug = slug });
    }

    public async Task<IEnumerable<AgentIdentity>> ListAsync(AccessScope scope)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<AgentIdentity>("""
            SELECT * FROM AgentIdentities WHERE TenantId = @TenantId ORDER BY Slug
            """, new { TenantId = scope.TenantId });
    }

    /// <summary>
    /// Creates the Principals row and its AgentIdentities row together. An agent identity without
    /// its principal is unusable, and a principal without its identity is an untracked actor, so
    /// they are written in one transaction.
    /// </summary>
    public async Task CreateAsync(AccessScope scope, Principal principal, AgentIdentity identity)
    {
        principal.TenantId = scope.TenantId;
        identity.TenantId = scope.TenantId;

        using var conn = _factory.CreateConnection();
        conn.Open();
        using var txn = conn.BeginTransaction();
        try
        {
            await conn.ExecuteAsync("""
                INSERT INTO Principals (Id, TenantId, Kind, DisplayName, Enabled, CreatedAt)
                VALUES (@Id, @TenantId, @Kind, @DisplayName, @Enabled, @CreatedAt)
                """, principal, transaction: txn);

            await conn.ExecuteAsync("""
                INSERT INTO AgentIdentities
                    (PrincipalId, TenantId, Slug, OwnerTeamId, Source, SourceRef, CapabilitiesJson, Enabled, CreatedAt)
                VALUES
                    (@PrincipalId, @TenantId, @Slug, @OwnerTeamId, @Source, @SourceRef, @CapabilitiesJson, @Enabled, @CreatedAt)
                """, identity, transaction: txn);

            txn.Commit();
        }
        catch
        {
            txn.Rollback();
            throw;
        }
    }

    /// <summary>Updates the reconcilable fields of an existing identity. Slug and PrincipalId are immutable.</summary>
    public async Task UpdateAsync(AccessScope scope, AgentIdentity identity)
    {
        identity.TenantId = scope.TenantId;
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            UPDATE AgentIdentities
            SET OwnerTeamId = @OwnerTeamId,
                Source = @Source,
                SourceRef = @SourceRef,
                CapabilitiesJson = @CapabilitiesJson,
                Enabled = @Enabled
            WHERE TenantId = @TenantId AND PrincipalId = @PrincipalId
            """, identity);
    }

    /// <summary>
    /// Enables or disables an identity, and the underlying principal with it — Principals.Enabled
    /// is the kill switch checked at scope construction, so leaving it set would let a "disabled"
    /// agent keep authenticating.
    /// </summary>
    public async Task SetEnabledAsync(AccessScope scope, string principalId, bool enabled)
    {
        using var conn = _factory.CreateConnection();
        conn.Open();
        using var txn = conn.BeginTransaction();
        try
        {
            await conn.ExecuteAsync("""
                UPDATE AgentIdentities SET Enabled = @Enabled
                WHERE TenantId = @TenantId AND PrincipalId = @PrincipalId
                """, new { TenantId = scope.TenantId, PrincipalId = principalId, Enabled = enabled }, transaction: txn);

            await conn.ExecuteAsync("""
                UPDATE Principals SET Enabled = @Enabled
                WHERE TenantId = @TenantId AND Id = @PrincipalId
                """, new { TenantId = scope.TenantId, PrincipalId = principalId, Enabled = enabled }, transaction: txn);

            txn.Commit();
        }
        catch
        {
            txn.Rollback();
            throw;
        }
    }

    /// <summary>
    /// Declared identities that were reconciled from the given repo. Used by reconciliation to find
    /// the ones that have disappeared from the repo and must be disabled.
    ///
    /// Managed identities are excluded — they are not repo-backed, and reconciliation driven by one
    /// repo must never disable an identity that repo does not own.
    ///
    /// The repo is matched by parsing <see cref="AgentIdentity.SourceRef"/> in memory rather than by
    /// a SQL LIKE prefix: repo URLs routinely contain <c>_</c>, which is a LIKE wildcard, and the
    /// ESCAPE syntax needed to handle that is exactly the kind of dialect-specific SQL the baseline
    /// avoids for the Turso port. Agent identities number in the dozens per tenant, so filtering the
    /// tenant's declared set client-side costs nothing.
    /// </summary>
    public async Task<IEnumerable<AgentIdentity>> ListDeclaredByRepoAsync(AccessScope scope, string repoUrl)
    {
        using var conn = _factory.CreateConnection();
        var declared = await conn.QueryAsync<AgentIdentity>("""
            SELECT * FROM AgentIdentities
            WHERE TenantId = @TenantId AND Source = @Source
            """, new { TenantId = scope.TenantId, Source = AgentIdentitySources.Declared });

        return declared.Where(i => AgentSourceRef.MatchesRepo(i.SourceRef, repoUrl)).ToList();
    }

    // ---------------------------------------------------------------------
    // Grants
    // ---------------------------------------------------------------------

    public async Task<IEnumerable<AgentGrant>> ListGrantsAsync(AccessScope scope, string agentPrincipalId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<AgentGrant>("""
            SELECT * FROM AgentGrants
            WHERE TenantId = @TenantId AND AgentPrincipalId = @AgentPrincipalId
            ORDER BY CreatedAt
            """, new { TenantId = scope.TenantId, AgentPrincipalId = agentPrincipalId });
    }

    public async Task AddGrantAsync(AccessScope scope, AgentGrant grant)
    {
        grant.TenantId = scope.TenantId;
        if (!GrantRoles.IsAllowedForScope(grant.ScopeType, grant.Role))
            throw new ArgumentException(
                $"Tenant-scope grants are restricted to '{GrantRoles.Viewer}' in v1; got '{grant.Role}'.", nameof(grant));

        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO AgentGrants (Id, TenantId, AgentPrincipalId, ScopeType, ScopeId, Role, GrantedByPrincipalId, CreatedAt)
            VALUES (@Id, @TenantId, @AgentPrincipalId, @ScopeType, @ScopeId, @Role, @GrantedByPrincipalId, @CreatedAt)
            """, grant);
    }

    public async Task RemoveGrantAsync(AccessScope scope, string grantId)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            DELETE FROM AgentGrants WHERE TenantId = @TenantId AND Id = @Id
            """, new { TenantId = scope.TenantId, Id = grantId });
    }

    /// <summary>Replaces an agent's grants with exactly the supplied set. Used by declarative reconciliation.</summary>
    public async Task ReplaceGrantsAsync(AccessScope scope, string agentPrincipalId, IEnumerable<AgentGrant> grants)
    {
        var list = grants.ToList();
        foreach (var grant in list)
        {
            if (!GrantRoles.IsAllowedForScope(grant.ScopeType, grant.Role))
                throw new ArgumentException(
                    $"Tenant-scope grants are restricted to '{GrantRoles.Viewer}' in v1; got '{grant.Role}'.", nameof(grants));
        }

        using var conn = _factory.CreateConnection();
        conn.Open();
        using var txn = conn.BeginTransaction();
        try
        {
            await conn.ExecuteAsync("""
                DELETE FROM AgentGrants WHERE TenantId = @TenantId AND AgentPrincipalId = @AgentPrincipalId
                """, new { TenantId = scope.TenantId, AgentPrincipalId = agentPrincipalId }, transaction: txn);

            foreach (var grant in list)
            {
                await conn.ExecuteAsync("""
                    INSERT INTO AgentGrants (Id, TenantId, AgentPrincipalId, ScopeType, ScopeId, Role, GrantedByPrincipalId, CreatedAt)
                    VALUES (@Id, @TenantId, @AgentPrincipalId, @ScopeType, @ScopeId, @Role, @GrantedByPrincipalId, @CreatedAt)
                    """, grant, transaction: txn);
            }

            txn.Commit();
        }
        catch
        {
            txn.Rollback();
            throw;
        }
    }

    // ---------------------------------------------------------------------
    // Spend limits
    // ---------------------------------------------------------------------

    /// <summary>
    /// The limits that apply to a principal: its own, its team's, and the tenant's. All three are
    /// returned because enforcement takes the most restrictive outcome across them rather than
    /// picking one — a principal under its own cap can still be refused by its tenant's.
    /// </summary>
    public async Task<IEnumerable<SpendLimit>> ListApplicableAsync(AccessScope scope, string? principalId, IEnumerable<string>? teamIds = null)
    {
        var teams = teamIds?.ToList() ?? [];
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<SpendLimit>("""
            SELECT * FROM SpendLimits
            WHERE TenantId = @TenantId
              AND (
                    SubjectType = 'tenant'
                 OR (SubjectType = 'principal' AND SubjectId = @PrincipalId)
                 OR (SubjectType = 'team' AND SubjectId IN @TeamIds)
              )
            """, new
        {
            TenantId = scope.TenantId,
            PrincipalId = principalId,
            // Dapper expands an empty IN list to (SELECT 1 WHERE 1=0), which is the intended
            // "no team limits" behaviour rather than a syntax error.
            TeamIds = teams.Count > 0 ? teams : new List<string> { "\0none" },
        });
    }

    public async Task UpsertLimitAsync(AccessScope scope, SpendLimit limit)
    {
        limit.TenantId = scope.TenantId;
        using var conn = _factory.CreateConnection();
        var updated = await conn.ExecuteAsync("""
            UPDATE SpendLimits
            SET PeriodDays = @PeriodDays,
                LimitUsd = @LimitUsd,
                MaxJobsPerDay = @MaxJobsPerDay,
                MaxConcurrentJobs = @MaxConcurrentJobs,
                MaxTokensPerMinute = @MaxTokensPerMinute
            WHERE TenantId = @TenantId AND SubjectType = @SubjectType
              AND ((SubjectId IS NULL AND @SubjectId IS NULL) OR SubjectId = @SubjectId)
            """, limit);

        if (updated == 0)
        {
            await conn.ExecuteAsync("""
                INSERT INTO SpendLimits
                    (Id, TenantId, SubjectType, SubjectId, PeriodDays, LimitUsd, MaxJobsPerDay, MaxConcurrentJobs, MaxTokensPerMinute, CreatedAt)
                VALUES
                    (@Id, @TenantId, @SubjectType, @SubjectId, @PeriodDays, @LimitUsd, @MaxJobsPerDay, @MaxConcurrentJobs, @MaxTokensPerMinute, @CreatedAt)
                """, limit);
        }
    }
}
