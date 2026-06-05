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
}
