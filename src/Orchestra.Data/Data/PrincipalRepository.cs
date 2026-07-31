using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Principals and users.
///
/// <para><b>This repository deliberately does not take an <see cref="AccessScope"/>.</b> It is the layer
/// that <i>constructs</i> one: <c>ICurrentPrincipal</c> resolves a tenant and a principal through these
/// methods before any scope exists, so requiring a scope here would be circular. Every method instead
/// takes <c>tenantId</c> explicitly and leads with it, which gives the same predicate — the difference is
/// only that the compiler cannot enforce it, so this file is small on purpose and stays that way.</para>
///
/// <para>Reachable only from tenant/principal resolution. Nothing in the request path should call it.</para>
/// </summary>
public class PrincipalRepository
{
    private readonly IDbConnectionFactory _factory;

    public PrincipalRepository(IDbConnectionFactory factory) => _factory = factory;

    /// <summary>
    /// Get a user principal by IdpSubject within a specific tenant. Joins Principal and User.
    /// Returns null if not found or if the principal is not of kind "user".
    /// Critical: every query must include TenantId predicate.
    /// </summary>
    public async Task<(Principal, User)?> GetUserByIdpSubjectAsync(string tenantId, string idpSubject)
    {
        using var conn = _factory.CreateConnection();
        var row = await conn.QueryFirstOrDefaultAsync<UserPrincipalRow>("""
            SELECT p.Id AS PrincipalId, p.DisplayName, p.Enabled, p.CreatedAt,
                   u.Email, u.LastSeenAt
            FROM Principals p
            INNER JOIN Users u ON p.Id = u.PrincipalId AND p.TenantId = u.TenantId
            WHERE p.TenantId = @TenantId AND p.Kind = 'user' AND u.IdpSubject = @IdpSubject
            """, new { TenantId = tenantId, IdpSubject = idpSubject });

        if (row is null) return null;

        var principal = new Principal
        {
            Id = row.PrincipalId,
            TenantId = tenantId,
            Kind = PrincipalKinds.User,
            DisplayName = row.DisplayName,
            Enabled = row.Enabled,
            CreatedAt = row.CreatedAt
        };

        var user = new User
        {
            PrincipalId = row.PrincipalId,
            TenantId = tenantId,
            IdpSubject = idpSubject,
            Email = row.Email,
            LastSeenAt = row.LastSeenAt
        };

        return (principal, user);
    }

    /// <summary>
    /// Get a principal by id within a specific tenant.
    /// Critical: every query must include TenantId predicate.
    /// </summary>
    public async Task<Principal?> GetByIdAsync(string tenantId, string principalId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Principal>("""
            SELECT * FROM Principals WHERE TenantId = @TenantId AND Id = @Id
            """, new { TenantId = tenantId, Id = principalId });
    }

    /// <summary>
    /// Update a user principal's LastSeenAt timestamp (called on each authenticated request).
    /// </summary>
    public async Task TouchLastSeenAsync(string tenantId, string principalId)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            UPDATE Users SET LastSeenAt = @LastSeenAt
            WHERE TenantId = @TenantId AND PrincipalId = @PrincipalId
            """, new { TenantId = tenantId, PrincipalId = principalId, LastSeenAt = DateTime.UtcNow });
    }

    /// <summary>
    /// The teams a principal belongs to, with the role held in each.
    ///
    /// <para>Lives here rather than on <c>TeamRepository</c> for the same reason nothing else in this
    /// file takes a scope: this runs <i>while</i> the scope is being constructed. <c>RequestScope</c>
    /// calls it to populate <see cref="AccessScope.TeamIds"/>, so requiring a scope would be circular
    /// in exactly the way <c>GetUserByIdpSubjectAsync</c> would be. It returns memberships of the named
    /// tenant only, and the tenant predicate leads.</para>
    ///
    /// <para>Note this is <i>not</i> what the SQL read predicates use — those run an <c>EXISTS</c>
    /// against <c>TeamMembers</c> directly so they cannot read a stale snapshot. This result feeds the
    /// checks that happen outside SQL: write-team resolution, <c>GET /api/me</c>, and the endpoint role
    /// gates.</para>
    /// </summary>
    public async Task<IReadOnlyList<TeamMember>> ListTeamMembershipsAsync(string tenantId, string principalId)
    {
        using var conn = _factory.CreateConnection();
        var rows = await conn.QueryAsync<TeamMember>("""
            SELECT TeamId, PrincipalId, TenantId, Role, CreatedAt
            FROM TeamMembers
            WHERE TenantId = @TenantId AND PrincipalId = @PrincipalId
            """, new { TenantId = tenantId, PrincipalId = principalId });
        return rows.ToList();
    }

    /// <summary>Row shape for the Principal+User join; Dapper does not map reliably to ValueTuple.</summary>
    private sealed class UserPrincipalRow
    {
        public string PrincipalId { get; set; } = string.Empty;
        public string DisplayName { get; set; } = string.Empty;
        public bool Enabled { get; set; }
        public DateTime CreatedAt { get; set; }
        public string? Email { get; set; }
        public DateTime? LastSeenAt { get; set; }
    }

    /// <summary>
    /// Find a tenant ID by the subject's first known User row (before tenant is known).
    ///
    /// This is the one deliberately tenant-unscoped query in the system. It runs before a tenant is known
    /// and is reachable only from tenant resolution (see ICurrentPrincipal resolution algorithm step 3b).
    /// It returns only a tenant id, never tenant data, and is safe because discovering a tenant from a
    /// subject's existing registration does not leak cross-tenant data.
    /// </summary>
    public async Task<string?> FindTenantIdBySubjectAsync(string idpSubject)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<string?>("""
            SELECT TenantId FROM Users WHERE IdpSubject = @IdpSubject
            """, new { IdpSubject = idpSubject });
    }

    /// <summary>
    /// Create a user principal and corresponding user record in one transaction.
    /// Critical: every operation must include TenantId predicate.
    /// </summary>
    /// <param name="defaultTeamId">
    /// The tenant's default team, joined as <c>member</c> in the same transaction.
    ///
    /// <para>Not a convenience. From phase 6 onwards reads resolve through team membership, so a
    /// principal provisioned onto no team can see only rows it created itself — including none of the
    /// team-visible agent work that is the point of the product. Joining here, atomically, is also what
    /// stops a crash between the two writes from leaving a principal permanently team-less. Null is
    /// tolerated for a tenant with no default team, which is a misconfiguration rather than a mode.</para>
    /// </param>
    public async Task CreateUserPrincipalAsync(Principal principal, User user, string? defaultTeamId = null)
    {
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
                INSERT INTO Users (PrincipalId, TenantId, IdpSubject, Email, LastSeenAt)
                VALUES (@PrincipalId, @TenantId, @IdpSubject, @Email, @LastSeenAt)
                """, user, transaction: txn);

            if (!string.IsNullOrWhiteSpace(defaultTeamId))
            {
                // The first principal into an ownerless team becomes its owner; everyone after is a
                // member. Without this, a freshly provisioned tenant has no owner anywhere — and since
                // there is no platform administrator to appoint one (ADR-16 decision 15), nobody could
                // ever manage membership or read the audit log. Read inside the transaction so two
                // concurrent first requests cannot both see zero owners.
                var ownerCount = await conn.ExecuteScalarAsync<int>("""
                    SELECT COUNT(*) FROM TeamMembers
                    WHERE TenantId = @TenantId AND TeamId = @TeamId AND Role = @Owner
                    """, new { principal.TenantId, TeamId = defaultTeamId, Owner = TeamRoles.Owner },
                    transaction: txn);

                await conn.ExecuteAsync("""
                    INSERT INTO TeamMembers (TeamId, PrincipalId, TenantId, Role, CreatedAt)
                    VALUES (@TeamId, @PrincipalId, @TenantId, @Role, @CreatedAt)
                    """, new
                {
                    TeamId = defaultTeamId,
                    PrincipalId = principal.Id,
                    TenantId = principal.TenantId,
                    Role = ownerCount == 0 ? TeamRoles.Owner : TeamRoles.Member,
                    CreatedAt = DateTime.UtcNow,
                }, transaction: txn);
            }

            txn.Commit();
        }
        catch
        {
            txn.Rollback();
            throw;
        }
    }
}
