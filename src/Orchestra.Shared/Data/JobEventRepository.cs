using Dapper;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Data;

public class JobEventRepository
{
    private readonly IDbConnectionFactory _factory;

    public JobEventRepository(IDbConnectionFactory factory) => _factory = factory;

    /// <summary>
    /// Inserts the event. Returns false when <paramref name="serviceBusMessageId"/> was already stored (SB redelivery).
    /// </summary>
    public async Task<bool> TryAppendAsync(JobEvent evt, string? serviceBusMessageId = null)
    {
        evt.ServiceBusMessageId = serviceBusMessageId;

        using var conn = _factory.CreateConnection();

        if (!string.IsNullOrEmpty(serviceBusMessageId))
        {
            var exists = await conn.ExecuteScalarAsync<int>(
                "SELECT COUNT(1) FROM JobEvents WHERE ServiceBusMessageId = @ServiceBusMessageId",
                new { ServiceBusMessageId = serviceBusMessageId });
            if (exists > 0)
                return false;
        }

        var rows = await conn.ExecuteAsync("""
            INSERT INTO JobEvents (Id, JobId, EventType, Data, CreatedAt, ServiceBusMessageId)
            VALUES (@Id, @JobId, @EventType, @Data, @CreatedAt, @ServiceBusMessageId)
            """, evt);

        return rows > 0;
    }

    public async Task AppendAsync(JobEvent evt)
    {
        await TryAppendAsync(evt);
    }

    public async Task<IEnumerable<JobEvent>> GetByJobIdAsync(string jobId, string? afterId = null)
    {
        using var conn = _factory.CreateConnection();
        if (afterId != null)
        {
            // Use ID-based pagination to avoid timestamp tie issues
            return await conn.QueryAsync<JobEvent>(
                @"SELECT * FROM JobEvents 
                  WHERE JobId = @JobId 
                  AND CreatedAt > (SELECT CreatedAt FROM JobEvents WHERE Id = @AfterId)
                  OR (JobId = @JobId AND Id != @AfterId 
                      AND CreatedAt = (SELECT CreatedAt FROM JobEvents WHERE Id = @AfterId)
                      AND Id > @AfterId)
                  ORDER BY CreatedAt, Id",
                new { JobId = jobId, AfterId = afterId });
        }
        return await conn.QueryAsync<JobEvent>(
            "SELECT * FROM JobEvents WHERE JobId = @JobId ORDER BY CreatedAt, Id",
            new { JobId = jobId });
    }

    public async Task<IEnumerable<JobEvent>> GetRecentAsync(
        string? jobId = null,
        string? eventType = null,
        DateTime? since = null,
        int limit = 100)
    {
        using var conn = _factory.CreateConnection();
        var sql = "SELECT TOP (@Limit) * FROM JobEvents WHERE 1=1";
        var p = new DynamicParameters();
        p.Add("Limit", Math.Min(limit, 500));
        if (!string.IsNullOrEmpty(jobId))    { sql += " AND JobId = @JobId";       p.Add("JobId", jobId); }
        if (!string.IsNullOrEmpty(eventType)){ sql += " AND EventType = @EventType"; p.Add("EventType", eventType); }
        if (since.HasValue)                  { sql += " AND CreatedAt > @Since";    p.Add("Since", since.Value); }
        sql += " ORDER BY CreatedAt DESC";
        return await conn.QueryAsync<JobEvent>(sql, p);
    }
}
