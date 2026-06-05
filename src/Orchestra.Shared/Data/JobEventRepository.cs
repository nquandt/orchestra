using Dapper;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Data;

public class JobEventRepository
{
    private readonly IDbConnectionFactory _factory;

    public JobEventRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task AppendAsync(JobEvent evt)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO JobEvents (Id, JobId, EventType, Data, CreatedAt)
            VALUES (@Id, @JobId, @EventType, @Data, @CreatedAt)
            """, evt);
    }

    public async Task<IEnumerable<JobEvent>> GetByJobIdAsync(string jobId, DateTime? since = null)
    {
        using var conn = _factory.CreateConnection();
        if (since.HasValue)
        {
            return await conn.QueryAsync<JobEvent>(
                "SELECT * FROM JobEvents WHERE JobId = @JobId AND CreatedAt > @Since ORDER BY CreatedAt",
                new { JobId = jobId, Since = since.Value });
        }
        return await conn.QueryAsync<JobEvent>(
            "SELECT * FROM JobEvents WHERE JobId = @JobId ORDER BY CreatedAt",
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
        p.Add("Limit", limit);
        if (!string.IsNullOrEmpty(jobId))    { sql += " AND JobId = @JobId";       p.Add("JobId", jobId); }
        if (!string.IsNullOrEmpty(eventType)){ sql += " AND EventType = @EventType"; p.Add("EventType", eventType); }
        if (since.HasValue)                  { sql += " AND CreatedAt > @Since";    p.Add("Since", since.Value); }
        sql += " ORDER BY CreatedAt DESC";
        return await conn.QueryAsync<JobEvent>(sql, p);
    }
}
