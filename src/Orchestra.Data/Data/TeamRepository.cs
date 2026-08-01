using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Teams and their membership.
///
/// <para>Every method takes an <see cref="AccessScope"/> first, like every other scoped repository.
/// The membership lookup that runs <i>before</i> a scope exists is deliberately not here — it is
/// <c>PrincipalRepository.ListTeamMembershipsAsync</c>, alongside the other scope-construction
/// queries, so that this class carries no exemption at all.</para>
/// </summary>
public class TeamRepository
{
    private readonly IDbConnectionFactory _factory;

    public TeamRepository(IDbConnectionFactory factory) => _factory = factory;

    /// <summary>
    /// Teams the caller can see: the ones they are a member of. A system scope sees the whole tenant's
    /// teams, which is what reconciliation and provisioning need.
    /// </summary>
    public async Task<IEnumerable<Team>> ListAsync(AccessScope scope)
    {
        using var conn = _factory.CreateConnection();
        if (scope.IsSystem)
            return await conn.QueryAsync<Team>(
                $"SELECT * FROM Teams {ScopeSql.Where()} ORDER BY Name",
                ScopeSql.Params(scope));

        return await conn.QueryAsync<Team>($"""
            SELECT t.* FROM Teams t
            {ScopeSql.Where("t")}
              AND EXISTS (SELECT 1 FROM TeamMembers tm
                          WHERE tm.TenantId = @{ScopeSql.TenantParam}
                            AND tm.PrincipalId = @{ScopeSql.PrincipalParam}
                            AND tm.TeamId = t.Id)
            ORDER BY t.Name
            """, ScopeSql.Params(scope));
    }

    public async Task<Team?> GetByIdAsync(AccessScope scope, string id)
    {
        using var conn = _factory.CreateConnection();
        if (scope.IsSystem)
            return await conn.QueryFirstOrDefaultAsync<Team>(
                $"SELECT * FROM Teams {ScopeSql.Where()} AND Id = @Id",
                ScopeSql.Params(scope, new { Id = id }));

        return await conn.QueryFirstOrDefaultAsync<Team>($"""
            SELECT t.* FROM Teams t
            {ScopeSql.Where("t")} AND t.Id = @Id
              AND EXISTS (SELECT 1 FROM TeamMembers tm
                          WHERE tm.TenantId = @{ScopeSql.TenantParam}
                            AND tm.PrincipalId = @{ScopeSql.PrincipalParam}
                            AND tm.TeamId = t.Id)
            """, ScopeSql.Params(scope, new { Id = id }));
    }

    /// <summary>
    /// Tenant-scoped fetch that skips the membership rule — the 404-vs-403 discriminator, and the
    /// slug-uniqueness check, which must see teams the caller is not in or it would let one tenant
    /// member silently collide with another's slug.
    /// </summary>
    public async Task<Team?> GetByIdUncheckedAsync(AccessScope scope, string id)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Team>(
            $"SELECT * FROM Teams {ScopeSql.Where()} AND Id = @Id",
            ScopeSql.Params(scope, new { Id = id }));
    }

    /// <summary>Slug uniqueness is per tenant, never global (access-control.md, "Teams and projects").</summary>
    public async Task<Team?> GetBySlugAsync(AccessScope scope, string slug)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Team>(
            $"SELECT * FROM Teams {ScopeSql.Where()} AND Slug = @Slug",
            ScopeSql.Params(scope, new { Slug = slug }));
    }

    public async Task CreateAsync(AccessScope scope, Team team)
    {
        team.TenantId = scope.TenantId;   // from the scope, never from the caller

        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO Teams (Id, TenantId, Name, Slug, CreatedAt)
            VALUES (@Id, @TenantId, @Name, @Slug, @CreatedAt)
            """, team);
    }

    // --- Membership ---

    /// <summary>
    /// Team members, joined to the identity columns needed to render them.
    ///
    /// <para>The join is not a convenience. A membership row carries only a 12-character
    /// <c>PrincipalId</c>, and nothing else in the API maps one to a person — so a share dialog or a
    /// member list could only ever display <c>9c6bf6d087de</c>, and adding a member would mean typing
    /// an opaque id the caller has no way to discover. Team members are exactly the set a human picks
    /// from, so this is where the names belong.</para>
    ///
    /// <para><c>LEFT JOIN Users</c>: agents are principals too and have no <c>Users</c> row, and not
    /// every identity provider returns an email. Both cases must list, not vanish.</para>
    ///
    /// <para>The <c>Principals</c>/<c>Users</c> joins are constrained to the scope's tenant as well as
    /// the membership row's, so this cannot read a name across a tenant boundary even if a membership
    /// row were somehow mis-tenanted.</para>
    /// </summary>
    public async Task<IEnumerable<TeamMemberDetail>> ListMembersAsync(AccessScope scope, string teamId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<TeamMemberDetail>(
            $"""
            SELECT tm.TeamId, tm.PrincipalId, tm.TenantId, tm.Role, tm.CreatedAt,
                   p.DisplayName, p.Kind, u.Email
            FROM TeamMembers tm
            INNER JOIN Principals p
                ON p.Id = tm.PrincipalId AND p.TenantId = @{ScopeSql.TenantParam}
            LEFT JOIN Users u
                ON u.PrincipalId = tm.PrincipalId AND u.TenantId = @{ScopeSql.TenantParam}
            WHERE {ScopeSql.Tenant("tm")} AND tm.TeamId = @TeamId
            ORDER BY tm.CreatedAt
            """,
            ScopeSql.Params(scope, new { TeamId = teamId }));
    }

    public async Task<TeamMember?> GetMemberAsync(AccessScope scope, string teamId, string principalId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<TeamMember>(
            $"SELECT * FROM TeamMembers {ScopeSql.Where()} AND TeamId = @TeamId AND PrincipalId = @PrincipalId",
            ScopeSql.Params(scope, new { TeamId = teamId, PrincipalId = principalId }));
    }

    /// <summary>Idempotent: re-adding an existing member updates their role rather than failing on the PK.</summary>
    public async Task AddMemberAsync(AccessScope scope, string teamId, string principalId, string role)
    {
        var normalized = TeamRoles.Normalize(role)
            ?? throw new ArgumentException($"'{role}' is not a team role.", nameof(role));

        using var conn = _factory.CreateConnection();
        var updated = await conn.ExecuteAsync(
            $"UPDATE TeamMembers SET Role = @Role {ScopeSql.Where()} AND TeamId = @TeamId AND PrincipalId = @PrincipalId",
            ScopeSql.Params(scope, new { TeamId = teamId, PrincipalId = principalId, Role = normalized }));
        if (updated > 0) return;

        await conn.ExecuteAsync($"""
            INSERT INTO TeamMembers (TeamId, PrincipalId, TenantId, Role, CreatedAt)
            VALUES (@TeamId, @PrincipalId, @{ScopeSql.TenantParam}, @Role, @CreatedAt)
            """, ScopeSql.Params(scope, new
        {
            TeamId = teamId,
            PrincipalId = principalId,
            Role = normalized,
            CreatedAt = DateTime.UtcNow,
        }));
    }

    public async Task<bool> RemoveMemberAsync(AccessScope scope, string teamId, string principalId)
    {
        using var conn = _factory.CreateConnection();
        var rows = await conn.ExecuteAsync(
            $"DELETE FROM TeamMembers {ScopeSql.Where()} AND TeamId = @TeamId AND PrincipalId = @PrincipalId",
            ScopeSql.Params(scope, new { TeamId = teamId, PrincipalId = principalId }));
        return rows > 0;
    }

    /// <summary>
    /// Owners remaining in a team. Removing the last owner would leave the team unadministrable by
    /// anyone — and there is no platform administrator to repair it (ADR-16 decision 15).
    /// </summary>
    public async Task<int> CountOwnersAsync(AccessScope scope, string teamId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>(
            $"SELECT COUNT(*) FROM TeamMembers {ScopeSql.Where()} AND TeamId = @TeamId AND Role = @Role",
            ScopeSql.Params(scope, new { TeamId = teamId, Role = TeamRoles.Owner }));
    }
}
