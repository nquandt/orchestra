using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Explicit per-principal grants on a project, for access that does not come from team membership.
/// </summary>
public class ProjectGrantRepository
{
    private readonly IDbConnectionFactory _factory;

    public ProjectGrantRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<IEnumerable<ProjectGrant>> ListForProjectAsync(AccessScope scope, string projectId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<ProjectGrant>(
            $"SELECT * FROM ProjectGrants {ScopeSql.Where()} AND ProjectId = @ProjectId ORDER BY CreatedAt",
            ScopeSql.Params(scope, new { ProjectId = projectId }));
    }

    public async Task<ProjectGrant?> GetAsync(AccessScope scope, string projectId, string principalId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<ProjectGrant>(
            $"SELECT * FROM ProjectGrants {ScopeSql.Where()} AND ProjectId = @ProjectId AND PrincipalId = @PrincipalId",
            ScopeSql.Params(scope, new { ProjectId = projectId, PrincipalId = principalId }));
    }

    public async Task UpsertAsync(AccessScope scope, string projectId, string principalId, string role, string? grantedBy)
    {
        var normalized = GrantRoles.Normalize(role)
            ?? throw new ArgumentException($"'{role}' is not a grant role.", nameof(role));

        using var conn = _factory.CreateConnection();
        var updated = await conn.ExecuteAsync($"""
            UPDATE ProjectGrants SET Role = @Role, GrantedByPrincipalId = @GrantedBy
            {ScopeSql.Where()} AND ProjectId = @ProjectId AND PrincipalId = @PrincipalId
            """, ScopeSql.Params(scope, new
        {
            ProjectId = projectId, PrincipalId = principalId, Role = normalized, GrantedBy = grantedBy,
        }));
        if (updated > 0) return;

        await conn.ExecuteAsync($"""
            INSERT INTO ProjectGrants (ProjectId, PrincipalId, TenantId, Role, GrantedByPrincipalId, CreatedAt)
            VALUES (@ProjectId, @PrincipalId, @{ScopeSql.TenantParam}, @Role, @GrantedBy, @CreatedAt)
            """, ScopeSql.Params(scope, new
        {
            ProjectId = projectId,
            PrincipalId = principalId,
            Role = normalized,
            GrantedBy = grantedBy,
            CreatedAt = DateTime.UtcNow,
        }));
    }

    public async Task<bool> DeleteAsync(AccessScope scope, string projectId, string principalId)
    {
        using var conn = _factory.CreateConnection();
        var rows = await conn.ExecuteAsync(
            $"DELETE FROM ProjectGrants {ScopeSql.Where()} AND ProjectId = @ProjectId AND PrincipalId = @PrincipalId",
            ScopeSql.Params(scope, new { ProjectId = projectId, PrincipalId = principalId }));
        return rows > 0;
    }
}
