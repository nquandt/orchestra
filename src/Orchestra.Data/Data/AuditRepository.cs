using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Repository for audit events. Append-only by design: no repository shall expose an update or delete path against
/// either AuditEvents or PlatformAuditEvents. Authority changes are immutable once recorded — the property that makes
/// the audit log trustworthy as evidence in investigations and security reviews.
/// </summary>
public class AuditRepository
{
    private readonly IDbConnectionFactory _factory;

    public AuditRepository(IDbConnectionFactory factory) => _factory = factory;

    /// <summary>
    /// Append an audit event to the tenant-scoped log.
    /// </summary>
    public async Task AppendAsync(AuditEvent e)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO AuditEvents (Id, TenantId, OccurredAt, ActorType, ActorId, Action, SubjectType, SubjectId, BeforeJson, AfterJson, Origin)
            VALUES (@Id, @TenantId, @OccurredAt, @ActorType, @ActorId, @Action, @SubjectType, @SubjectId, @BeforeJson, @AfterJson, @Origin)
            """, e);
    }

    /// <summary>
    /// List audit events for a tenant, with optional filters by subject, actor, and time window.
    /// Always filters by TenantId first — the leading predicate that makes cross-tenant leaks impossible.
    /// </summary>
    public async Task<IEnumerable<AuditEvent>> ListAsync(
        string tenantId,
        string? subjectType = null,
        string? subjectId = null,
        string? actorId = null,
        DateTime? since = null,
        DateTime? until = null)
    {
        var sql = "SELECT * FROM AuditEvents WHERE TenantId = @TenantId";
        var parameters = new { TenantId = tenantId };
        var dynamicParams = new DynamicParameters(parameters);

        if (!string.IsNullOrEmpty(subjectType))
        {
            sql += " AND SubjectType = @SubjectType";
            dynamicParams.Add("SubjectType", subjectType);
        }

        if (!string.IsNullOrEmpty(subjectId))
        {
            sql += " AND SubjectId = @SubjectId";
            dynamicParams.Add("SubjectId", subjectId);
        }

        if (!string.IsNullOrEmpty(actorId))
        {
            sql += " AND ActorId = @ActorId";
            dynamicParams.Add("ActorId", actorId);
        }

        if (since.HasValue)
        {
            sql += " AND OccurredAt >= @Since";
            dynamicParams.Add("Since", since.Value);
        }

        if (until.HasValue)
        {
            sql += " AND OccurredAt <= @Until";
            dynamicParams.Add("Until", until.Value);
        }

        sql += " ORDER BY OccurredAt DESC";

        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<AuditEvent>(sql, dynamicParams);
    }

    /// <summary>
    /// Append a platform audit event to the control-plane log.
    /// Platform events record control-plane actions (tenant lifecycle, cap assignment) and must never be reachable
    /// through tenant-scoped endpoints like GET /api/audit.
    /// </summary>
    public async Task AppendPlatformAsync(PlatformAuditEvent e)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO PlatformAuditEvents (Id, OccurredAt, ActorRef, Action, TenantId, BeforeJson, AfterJson)
            VALUES (@Id, @OccurredAt, @ActorRef, @Action, @TenantId, @BeforeJson, @AfterJson)
            """, e);
    }
}
