using System.Data;
using Dapper;
using Microsoft.Data.Sqlite;
using Orchestra.Data;
using Orchestra.Domain.Models;
using Xunit;

namespace Orchestra.Shared.Tests;

public class TaskRepositoryListTests
{
    static TaskRepositoryListTests()
    {
        DataServiceExtensions.RegisterDapperTypeHandlers();
    }

    [Fact]
    public async Task ListAsync_status_filter_matches_string_and_legacy_numeric_status()
    {
        var factory = new SqliteConnectionFactory();
        var repo = new TaskRepository(factory);
        var scope = AccessScope.SystemForTeam("t-tenant", "t-team");

        await repo.CreateAsync(scope, new AgentTask { Id = "t-ready", Title = "Ready", Status = TaskStatuses.Ready });
        await repo.CreateAsync(scope, new AgentTask { Id = "t-done", Title = "Done", Status = "5" });

        var completed = (await repo.ListAsync(scope, status: "completed")).ToList();
        Assert.Single(completed);
        Assert.Equal("t-done", completed[0].Id);
        Assert.Equal(TaskStatuses.Completed, completed[0].Status);

        var ready = (await repo.ListAsync(scope, status: "Ready")).ToList();
        Assert.Single(ready);
        Assert.Equal("t-ready", ready[0].Id);
    }

    private sealed class SqliteConnectionFactory : IDbConnectionFactory
    {
        public SqliteConnectionFactory()
        {
            ConnectionString = $"Data Source={Path.Combine(Path.GetTempPath(), $"orchestra-taskrepo-{Guid.NewGuid():N}.db")}";
            using var conn = new SqliteConnection(ConnectionString);
            conn.Open();
            conn.Execute("""
                CREATE TABLE Tasks (
                    Id TEXT PRIMARY KEY,
                    TenantId TEXT NOT NULL,
                    TeamId TEXT NOT NULL,
                    ProjectId TEXT NOT NULL,
                    ParentId TEXT,
                    AssignedJobId TEXT,
                    Title TEXT NOT NULL,
                    Description TEXT NOT NULL,
                    Status TEXT NOT NULL,
                    Priority INTEGER NOT NULL,
                    RoleId TEXT,
                    Mode TEXT NOT NULL,
                    DependencyIds TEXT,
                    DependencyRule TEXT NOT NULL,
                    ResultSummary TEXT,
                    ResultArtifacts TEXT,
                    SessionId TEXT,
                    GitBranch TEXT,
                    ActorType TEXT,
                    ActorId TEXT,
                    TriggeredByJobId TEXT,
                    Origin TEXT,
                    CreatedBy TEXT NOT NULL,
                    CreatedAt TEXT NOT NULL,
                    StartedAt TEXT,
                    CompletedAt TEXT
                );
                """);
        }

        public string ConnectionString { get; }

        public IDbConnection CreateConnection()
        {
            var conn = new SqliteConnection(ConnectionString);
            conn.Open();
            return conn;
        }
    }
}
