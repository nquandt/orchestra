using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Session shares — who, besides the creator, may read or steer one session's transcript.
///
/// <para>This repository only records and reads the rows. Whether a share <i>may</i> be created is an
/// endpoint decision (session creator only), and whether a <c>collaborator</c> share may be <i>used</i>
/// is re-checked at every use, because project access can be revoked after the share was issued
/// (access-control.md AQ-02). Neither check belongs here: this class must stay the boring one.</para>
/// </summary>
public class SessionShareRepository
{
    private readonly IDbConnectionFactory _factory;

    public SessionShareRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<IEnumerable<SessionShare>> ListForSessionAsync(AccessScope scope, string jobId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<SessionShare>(
            $"SELECT * FROM SessionShares {ScopeSql.Where()} AND JobId = @JobId ORDER BY CreatedAt",
            ScopeSql.Params(scope, new { JobId = jobId }));
    }

    /// <summary>The caller's own share on a session, if any — the use-time half of the collaborator rule.</summary>
    public async Task<SessionShare?> GetAsync(AccessScope scope, string jobId, string principalId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<SessionShare>(
            $"SELECT * FROM SessionShares {ScopeSql.Where()} AND JobId = @JobId AND PrincipalId = @PrincipalId",
            ScopeSql.Params(scope, new { JobId = jobId, PrincipalId = principalId }));
    }

    /// <summary>Idempotent: re-sharing with an existing grantee changes their role rather than failing on the PK.</summary>
    public async Task UpsertAsync(AccessScope scope, string jobId, string principalId, string role, string? grantedBy)
    {
        var normalized = ShareRoles.Normalize(role)
            ?? throw new ArgumentException($"'{role}' is not a share role.", nameof(role));

        using var conn = _factory.CreateConnection();
        var updated = await conn.ExecuteAsync($"""
            UPDATE SessionShares SET Role = @Role, GrantedByPrincipalId = @GrantedBy
            {ScopeSql.Where()} AND JobId = @JobId AND PrincipalId = @PrincipalId
            """, ScopeSql.Params(scope, new
        {
            JobId = jobId, PrincipalId = principalId, Role = normalized, GrantedBy = grantedBy,
        }));
        if (updated > 0) return;

        await conn.ExecuteAsync($"""
            INSERT INTO SessionShares (JobId, PrincipalId, TenantId, Role, GrantedByPrincipalId, CreatedAt)
            VALUES (@JobId, @PrincipalId, @{ScopeSql.TenantParam}, @Role, @GrantedBy, @CreatedAt)
            """, ScopeSql.Params(scope, new
        {
            JobId = jobId,
            PrincipalId = principalId,
            Role = normalized,
            GrantedBy = grantedBy,
            CreatedAt = DateTime.UtcNow,
        }));
    }

    public async Task<bool> DeleteAsync(AccessScope scope, string jobId, string principalId)
    {
        using var conn = _factory.CreateConnection();
        var rows = await conn.ExecuteAsync(
            $"DELETE FROM SessionShares {ScopeSql.Where()} AND JobId = @JobId AND PrincipalId = @PrincipalId",
            ScopeSql.Params(scope, new { JobId = jobId, PrincipalId = principalId }));
        return rows > 0;
    }
}
