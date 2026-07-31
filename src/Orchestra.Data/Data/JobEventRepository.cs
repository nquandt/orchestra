using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// The job event log. Every method takes an <see cref="AccessScope"/> first — see
/// <see cref="JobRepository"/> for why enforcement lives here rather than in the endpoints.
/// </summary>
public class JobEventRepository
{
    private readonly IDbConnectionFactory _factory;

    public JobEventRepository(IDbConnectionFactory factory) => _factory = factory;

    /// <summary>
    /// Inserts the event. Returns false when <paramref name="serviceBusMessageId"/> was already stored (SB redelivery).
    /// </summary>
    public async Task<bool> TryAppendAsync(AccessScope scope, JobEvent evt, string? serviceBusMessageId = null)
    {
        evt.ServiceBusMessageId = serviceBusMessageId;
        (evt.TenantId, evt.TeamId) = ScopeSql.StampFor(scope, evt.TeamId);

        using var conn = _factory.CreateConnection();

        if (!string.IsNullOrEmpty(serviceBusMessageId))
        {
            // Deliberately NOT tenant-scoped, matching UX_JobEvents_ServiceBusMessageId in the baseline:
            // the message id is globally unique by construction, and this lookup exists to make
            // redelivery idempotent, not to scope. Scoping it would let a redelivered message insert a
            // duplicate row whenever the scope differed, defeating the unique index with a hard error.
            var exists = await conn.ExecuteScalarAsync<int>(
                "SELECT COUNT(1) FROM JobEvents WHERE ServiceBusMessageId = @ServiceBusMessageId",
                new { ServiceBusMessageId = serviceBusMessageId });
            if (exists > 0)
                return false;
        }

        var rows = await conn.ExecuteAsync("""
            INSERT INTO JobEvents (Id, TenantId, TeamId, JobId, EventType, Data, CreatedAt, ServiceBusMessageId)
            VALUES (@Id, @TenantId, @TeamId, @JobId, @EventType, @Data, @CreatedAt, @ServiceBusMessageId)
            """, evt);

        return rows > 0;
    }

    public async Task AppendAsync(AccessScope scope, JobEvent evt)
    {
        await TryAppendAsync(scope, evt);
    }

    public async Task<IEnumerable<JobEvent>> GetByJobIdAsync(AccessScope scope, string jobId, string? afterId = null)
    {
        using var conn = _factory.CreateConnection();
        if (afterId != null)
        {
            // ID-based pagination to avoid timestamp tie issues. The cursor subquery is scoped too:
            // an unscoped cursor would let a caller page a foreign tenant's stream by guessing an id.
            // Note the parentheses around the OR — the tenant predicate must apply to BOTH branches.
            return await conn.QueryAsync<JobEvent>(
                $"""
                SELECT e.* FROM JobEvents e
                {ScopeSql.WhereJobEventRead(scope, "e")} AND e.JobId = @JobId
                  AND (
                        e.CreatedAt > (SELECT CreatedAt FROM JobEvents WHERE {ScopeSql.Tenant()} AND Id = @AfterId)
                     OR (e.Id != @AfterId
                         AND e.CreatedAt = (SELECT CreatedAt FROM JobEvents WHERE {ScopeSql.Tenant()} AND Id = @AfterId)
                         AND e.Id > @AfterId)
                      )
                ORDER BY e.CreatedAt, e.Id
                """,
                ScopeSql.Params(scope, new { JobId = jobId, AfterId = afterId }));
        }
        return await conn.QueryAsync<JobEvent>(
            $"""
            SELECT e.* FROM JobEvents e {ScopeSql.WhereJobEventRead(scope, "e")} AND e.JobId = @JobId
            ORDER BY e.CreatedAt, e.Id
            """,
            ScopeSql.Params(scope, new { JobId = jobId }));
    }

    public async Task<IEnumerable<JobEvent>> GetRecentAsync(
        AccessScope scope,
        string? jobId = null,
        string? eventType = null,
        DateTime? since = null,
        int limit = 100)
    {
        using var conn = _factory.CreateConnection();
        // This is the global feed (/api/events and its SSE stream). Filtering it per-event by
        // readability is what stops the firehose from being the way around every other rule — before
        // phase 6 it was tenant-filtered only, so any tenant member saw every colleague's private
        // session transcript scroll past.
        var sql = $"SELECT TOP (@Limit) e.* FROM JobEvents e {ScopeSql.WhereJobEventRead(scope, "e")}";
        var p = ScopeSql.Params(scope);
        p.Add("Limit", Math.Min(limit, 500));
        if (!string.IsNullOrEmpty(jobId))    { sql += " AND e.JobId = @JobId";         p.Add("JobId", jobId); }
        if (!string.IsNullOrEmpty(eventType)){ sql += " AND e.EventType = @EventType"; p.Add("EventType", eventType); }
        if (since.HasValue)                  { sql += " AND e.CreatedAt > @Since";     p.Add("Since", since.Value); }
        sql += " ORDER BY e.CreatedAt DESC";
        return await conn.QueryAsync<JobEvent>(sql, p);
    }
}
