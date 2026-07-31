using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Shared.Tests.Infrastructure;
using Xunit;

namespace Orchestra.Shared.Tests;

[Collection(SqlServerCollection.Name)]
public class JobEventRepositoryTests
{
    private readonly JobEventRepository _repo;
    private readonly string _connectionString;

    public JobEventRepositoryTests(SqlServerFixture sql)
    {
        _connectionString = sql.ConnectionString;
        _repo = new JobEventRepository(new DbConnectionFactory(sql.ConnectionString));
    }

    /// <summary>Events are tenant-owned, so appending one needs a scope like any other write.</summary>
    private async Task<AccessScope> SeedScopeAsync()
    {
        using var conn = new Microsoft.Data.SqlClient.SqlConnection(_connectionString);
        var row = await Dapper.SqlMapper.QueryFirstAsync<(string Id, string? DefaultTeamId)>(
            conn, "SELECT TOP 1 Id, DefaultTeamId FROM Tenants ORDER BY CreatedAt");
        return AccessScope.SystemForTeam(row.Id, row.DefaultTeamId!);
    }

    [RequiresDockerFact]
    public async Task TryAppendAsync_Dedupes_ServiceBusMessageId()
    {
        var scope = await SeedScopeAsync();
        var jobId = Guid.NewGuid().ToString("N")[..12];
        var msgId = $"msg-{Guid.NewGuid():N}";

        Assert.True(await _repo.TryAppendAsync(
            scope,
            new JobEvent { JobId = jobId, EventType = "worker.completed", Data = "{}" },
            msgId));
        Assert.False(await _repo.TryAppendAsync(
            scope,
            new JobEvent { JobId = jobId, EventType = "worker.completed", Data = "{}" },
            msgId));

        var rows = (await _repo.GetByJobIdAsync(scope, jobId)).ToList();
        Assert.Single(rows);
    }

    [RequiresDockerFact]
    public async Task TryAppendAsync_Allows_Null_MessageId()
    {
        var scope = await SeedScopeAsync();
        var jobId = Guid.NewGuid().ToString("N")[..12];

        Assert.True(await _repo.TryAppendAsync(scope, new JobEvent { JobId = jobId, EventType = "agent_log", Data = "{}" }));
        Assert.True(await _repo.TryAppendAsync(scope, new JobEvent { JobId = jobId, EventType = "agent_log", Data = "{}" }));
        Assert.Equal(2, (await _repo.GetByJobIdAsync(scope, jobId)).Count());
    }
}
