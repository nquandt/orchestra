using Dapper;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Data;

public class JobRepository
{
    private readonly IDbConnectionFactory _factory;

    public JobRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<Job?> GetByIdAsync(string id)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Job>(
            "SELECT * FROM Jobs WHERE Id = @Id", new { Id = id });
    }

    public async Task<IEnumerable<Job>> ListAsync(int limit = 100)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<Job>(
            "SELECT * FROM Jobs ORDER BY CreatedAt DESC OFFSET 0 ROWS FETCH NEXT @Limit ROWS ONLY",
            new { Limit = limit });
    }

    public async Task<IEnumerable<Job>> ListSqliteAsync(int limit = 100)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<Job>(
            "SELECT * FROM Jobs ORDER BY CreatedAt DESC LIMIT @Limit",
            new { Limit = limit });
    }

    public async Task<IEnumerable<Job>> ListOrderedAsync(int limit = 100)
    {
        if (_factory.IsSqlite) return await ListSqliteAsync(limit);
        return await ListAsync(limit);
    }

    public async Task CreateAsync(Job job)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO Jobs (Id, ProjectId, TaskId, RepoUrl, Branch, Prompt, Model,
                Status, ContainerId, ContainerHost, ContainerPort, CredentialName,
                CreatedBy, CreatedAt, StartedAt, CompletedAt, ResultSummary, ErrorMessage)
            VALUES (@Id, @ProjectId, @TaskId, @RepoUrl, @Branch, @Prompt, @Model,
                @Status, @ContainerId, @ContainerHost, @ContainerPort, @CredentialName,
                @CreatedBy, @CreatedAt, @StartedAt, @CompletedAt, @ResultSummary, @ErrorMessage)
            """, job);
    }

    public async Task UpdateAsync(Job job)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            UPDATE Jobs SET
                Status = @Status,
                Model = @Model,
                ContainerId = @ContainerId,
                ContainerHost = @ContainerHost,
                ContainerPort = @ContainerPort,
                CredentialName = @CredentialName,
                StartedAt = @StartedAt,
                CompletedAt = @CompletedAt,
                ResultSummary = @ResultSummary,
                ErrorMessage = @ErrorMessage
            WHERE Id = @Id
            """, job);
    }
}
