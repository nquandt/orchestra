using Microsoft.Data.Sqlite;
using Orchestra.Shared.Data;
using Orchestra.Shared.Models;
using Xunit;

namespace Orchestra.Shared.Tests;

public class JobEventRepositoryTests : IDisposable
{
    private readonly SqliteConnection _conn;
    private readonly JobEventRepository _repo;

    public JobEventRepositoryTests()
    {
        _conn = new SqliteConnection("Data Source=JobEventRepoTests;Mode=Memory;Cache=Shared");
        _conn.Open();
        Exec("""
            CREATE TABLE JobEvents (
                Id TEXT NOT NULL PRIMARY KEY,
                JobId TEXT NOT NULL,
                EventType TEXT NOT NULL,
                Data TEXT NOT NULL,
                CreatedAt TEXT NOT NULL,
                ServiceBusMessageId TEXT NULL
            );
            CREATE UNIQUE INDEX UX_JobEvents_ServiceBusMessageId ON JobEvents (ServiceBusMessageId)
                WHERE ServiceBusMessageId IS NOT NULL;
            """);
        _repo = new JobEventRepository(new InlineConnectionFactory(_conn.ConnectionString));
    }

    public void Dispose() => _conn.Dispose();

    [Fact]
    public async Task TryAppendAsync_Dedupes_ServiceBusMessageId()
    {
        var evt = new JobEvent { JobId = "job1", EventType = "worker.completed", Data = "{}" };

        Assert.True(await _repo.TryAppendAsync(evt, "msg-abc"));
        Assert.False(await _repo.TryAppendAsync(
            new JobEvent { JobId = "job1", EventType = "worker.completed", Data = "{}" },
            "msg-abc"));

        var rows = (await _repo.GetByJobIdAsync("job1")).ToList();
        Assert.Single(rows);
    }

    [Fact]
    public async Task TryAppendAsync_Allows_Null_MessageId()
    {
        Assert.True(await _repo.TryAppendAsync(new JobEvent { JobId = "j2", EventType = "agent_log", Data = "{}" }));
        Assert.True(await _repo.TryAppendAsync(new JobEvent { JobId = "j2", EventType = "agent_log", Data = "{}" }));
        Assert.Equal(2, (await _repo.GetByJobIdAsync("j2")).Count());
    }

    private void Exec(string sql)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    private sealed class InlineConnectionFactory : IDbConnectionFactory
    {
        public InlineConnectionFactory(string connectionString) => ConnectionString = connectionString;
        public string ConnectionString { get; }
        public bool IsSqlite => true;
        public System.Data.IDbConnection CreateConnection() => new SqliteConnection(ConnectionString);
    }
}
