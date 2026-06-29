using Microsoft.Data.SqlClient;
using Orchestra.Shared.Data;
using Orchestra.Shared.Models;
using Xunit;

namespace Orchestra.Shared.Tests;

/// <summary>
/// Integration tests — require SQL Server. Set ConnectionStrings__orchestradb-v2
/// (Aspire AppHost, Docker SQL Server, or Azure SQL connection string).
/// </summary>
public class JobEventRepositoryTests : IDisposable
{
    private readonly JobEventRepository? _repo;
    private readonly string? _skipReason;
    private readonly string? _connectionString;

    public JobEventRepositoryTests()
    {
        _connectionString = Environment.GetEnvironmentVariable("ConnectionStrings__orchestradb-v2");
        if (string.IsNullOrWhiteSpace(_connectionString))
        {
            _skipReason = "Set ConnectionStrings__orchestradb-v2 to run (Aspire AppHost or Docker SQL Server)";
            return;
        }

        EnsureJobEventsTable();
        _repo = new JobEventRepository(new DbConnectionFactory(_connectionString));
    }

    public void Dispose()
    {
        if (_connectionString is null) return;
        using var conn = new SqlConnection(_connectionString);
        conn.Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "DELETE FROM JobEvents WHERE JobId IN ('job1', 'j2')";
        cmd.ExecuteNonQuery();
    }

    [Fact]
    public async Task TryAppendAsync_Dedupes_ServiceBusMessageId()
    {
        RequireSql();
        var evt = new JobEvent { JobId = "job1", EventType = "worker.completed", Data = "{}" };

        Assert.True(await _repo!.TryAppendAsync(evt, "msg-abc"));
        Assert.False(await _repo.TryAppendAsync(
            new JobEvent { JobId = "job1", EventType = "worker.completed", Data = "{}" },
            "msg-abc"));

        var rows = (await _repo.GetByJobIdAsync("job1")).ToList();
        Assert.Single(rows);
    }

    [Fact]
    public async Task TryAppendAsync_Allows_Null_MessageId()
    {
        RequireSql();
        Assert.True(await _repo!.TryAppendAsync(new JobEvent { JobId = "j2", EventType = "agent_log", Data = "{}" }));
        Assert.True(await _repo.TryAppendAsync(new JobEvent { JobId = "j2", EventType = "agent_log", Data = "{}" }));
        Assert.Equal(2, (await _repo.GetByJobIdAsync("j2")).Count());
    }

    private void RequireSql()
    {
        if (_repo is null)
            Assert.Fail(_skipReason ?? "SQL Server connection string required");
    }

    private void EnsureJobEventsTable()
    {
        using var conn = new SqlConnection(_connectionString);
        conn.Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = """
            IF OBJECT_ID('JobEvents', 'U') IS NULL
            CREATE TABLE JobEvents (
                Id NVARCHAR(12) NOT NULL PRIMARY KEY,
                JobId NVARCHAR(12) NOT NULL,
                EventType NVARCHAR(255) NOT NULL,
                Data NVARCHAR(MAX) NOT NULL,
                ServiceBusMessageId NVARCHAR(128) NULL,
                CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_JobEvents_Test_CreatedAt DEFAULT GETUTCDATE()
            );
            IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_JobEvents_ServiceBusMessageId')
            CREATE UNIQUE INDEX UX_JobEvents_ServiceBusMessageId ON JobEvents (ServiceBusMessageId)
                WHERE ServiceBusMessageId IS NOT NULL;
            """;
        cmd.ExecuteNonQuery();
    }
}
