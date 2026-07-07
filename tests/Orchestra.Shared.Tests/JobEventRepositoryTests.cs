using Orchestra.Shared.Data;
using Orchestra.Shared.Models;
using Orchestra.Shared.Tests.Infrastructure;
using Xunit;

namespace Orchestra.Shared.Tests;

[Collection(SqlServerCollection.Name)]
public class JobEventRepositoryTests
{
    private readonly JobEventRepository _repo;

    public JobEventRepositoryTests(SqlServerFixture sql)
    {
        _repo = new JobEventRepository(new DbConnectionFactory(sql.ConnectionString));
    }

    [RequiresDockerFact]
    public async Task TryAppendAsync_Dedupes_ServiceBusMessageId()
    {
        var jobId = Guid.NewGuid().ToString("N")[..12];
        var msgId = $"msg-{Guid.NewGuid():N}";

        Assert.True(await _repo.TryAppendAsync(
            new JobEvent { JobId = jobId, EventType = "worker.completed", Data = "{}" },
            msgId));
        Assert.False(await _repo.TryAppendAsync(
            new JobEvent { JobId = jobId, EventType = "worker.completed", Data = "{}" },
            msgId));

        var rows = (await _repo.GetByJobIdAsync(jobId)).ToList();
        Assert.Single(rows);
    }

    [RequiresDockerFact]
    public async Task TryAppendAsync_Allows_Null_MessageId()
    {
        var jobId = Guid.NewGuid().ToString("N")[..12];

        Assert.True(await _repo.TryAppendAsync(new JobEvent { JobId = jobId, EventType = "agent_log", Data = "{}" }));
        Assert.True(await _repo.TryAppendAsync(new JobEvent { JobId = jobId, EventType = "agent_log", Data = "{}" }));
        Assert.Equal(2, (await _repo.GetByJobIdAsync(jobId)).Count());
    }
}
