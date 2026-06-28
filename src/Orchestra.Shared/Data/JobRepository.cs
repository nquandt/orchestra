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

    public async Task<IReadOnlyDictionary<string, Job>> GetByIdsAsync(IEnumerable<string> ids)
    {
        var list = ids.Where(id => !string.IsNullOrEmpty(id)).Distinct().ToArray();
        if (list.Length == 0)
            return new Dictionary<string, Job>();

        using var conn = _factory.CreateConnection();
        var jobs = await conn.QueryAsync<Job>(
            "SELECT * FROM Jobs WHERE Id IN @Ids", new { Ids = list });
        return jobs.ToDictionary(j => j.Id);
    }

    public async Task<IEnumerable<Job>> ListByTaskIdAsync(string taskId, int limit = 50)
    {
        using var conn = _factory.CreateConnection();
        if (_factory.IsSqlite)
        {
            return await conn.QueryAsync<Job>(
                """
                SELECT * FROM Jobs WHERE TaskId = @TaskId
                ORDER BY CreatedAt DESC LIMIT @Limit
                """,
                new { TaskId = taskId, Limit = limit });
        }

        return await conn.QueryAsync<Job>(
            """
            SELECT * FROM Jobs WHERE TaskId = @TaskId
            ORDER BY CreatedAt DESC
            OFFSET 0 ROWS FETCH NEXT @Limit ROWS ONLY
            """,
            new { TaskId = taskId, Limit = limit });
    }

    public async Task<Job?> GetActiveByTaskIdAsync(string taskId)
    {
        var active = new[]
        {
            JobStatus.Queued,
            JobStatus.Provisioning,
            JobStatus.Running,
            JobStatus.Paused,
            JobStatus.WaitingHuman,
        };
        var statuses = active.Select(s => s.ToString()).ToArray();

        using var conn = _factory.CreateConnection();
        if (_factory.IsSqlite)
        {
            return await conn.QueryFirstOrDefaultAsync<Job>(
                """
                SELECT * FROM Jobs
                WHERE TaskId = @TaskId AND Status IN @Statuses
                ORDER BY CreatedAt DESC LIMIT 1
                """,
                new { TaskId = taskId, Statuses = statuses });
        }

        return await conn.QueryFirstOrDefaultAsync<Job>(
            """
            SELECT TOP 1 * FROM Jobs
            WHERE TaskId = @TaskId AND Status IN @Statuses
            ORDER BY CreatedAt DESC
            """,
            new { TaskId = taskId, Statuses = statuses });
    }

    public async Task<IEnumerable<Job>> ListAsync(int limit = 100, bool includeArchived = false)
    {
        using var conn = _factory.CreateConnection();
        if (includeArchived)
        {
            return await conn.QueryAsync<Job>(
                """
                SELECT * FROM Jobs
                WHERE IsArchived = 1
                ORDER BY CreatedAt DESC
                OFFSET 0 ROWS FETCH NEXT @Limit ROWS ONLY
                """,
                new { Limit = limit });
        }

        // Non-archived: tolerate DBs that haven't run the IsArchived migration yet
        return await conn.QueryAsync<Job>(
            """
            SELECT * FROM Jobs
            WHERE IsArchived = 0 OR IsArchived IS NULL
            ORDER BY CreatedAt DESC
            OFFSET 0 ROWS FETCH NEXT @Limit ROWS ONLY
            """,
            new { Limit = limit });
    }

    public async Task<IEnumerable<Job>> ListSqliteAsync(int limit = 100, bool includeArchived = false)
    {
        using var conn = _factory.CreateConnection();
        if (includeArchived)
        {
            return await conn.QueryAsync<Job>(
                """
                SELECT * FROM Jobs
                WHERE IsArchived = 1
                ORDER BY CreatedAt DESC
                LIMIT @Limit
                """,
                new { Limit = limit });
        }

        return await conn.QueryAsync<Job>(
            """
            SELECT * FROM Jobs
            WHERE IsArchived = 0 OR IsArchived IS NULL
            ORDER BY CreatedAt DESC
            LIMIT @Limit
            """,
            new { Limit = limit });
    }

    public async Task<IEnumerable<Job>> ListOrderedAsync(int limit = 100, bool includeArchived = false)
    {
        try
        {
            if (_factory.IsSqlite) return await ListSqliteAsync(limit, includeArchived);
            return await ListAsync(limit, includeArchived);
        }
        catch (Exception ex) when (IsMissingColumn(ex, "IsArchived"))
        {
            if (includeArchived) return [];
            using var conn = _factory.CreateConnection();
            return _factory.IsSqlite
                ? await conn.QueryAsync<Job>(
                    "SELECT * FROM Jobs ORDER BY CreatedAt DESC LIMIT @Limit", new { Limit = limit })
                : await conn.QueryAsync<Job>(
                    "SELECT * FROM Jobs ORDER BY CreatedAt DESC OFFSET 0 ROWS FETCH NEXT @Limit ROWS ONLY",
                    new { Limit = limit });
        }
    }

    private static bool IsMissingColumn(Exception ex, string column) =>
        ex.Message.Contains(column, StringComparison.OrdinalIgnoreCase)
        || (ex.InnerException?.Message.Contains(column, StringComparison.OrdinalIgnoreCase) ?? false);

    public async Task<bool> SetArchivedAsync(string id, bool archived)
    {
        using var conn = _factory.CreateConnection();
        var rows = await conn.ExecuteAsync(
            "UPDATE Jobs SET IsArchived = @Archived WHERE Id = @Id",
            new { Id = id, Archived = archived });
        return rows > 0;
    }

    public async Task CreateAsync(Job job)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO Jobs (Id, ProjectId, TaskId, RepoUrl, Branch, Prompt, Model,
                Status, ContainerId, ContainerHost, ContainerPort, CredentialName,
                CreatedBy, CreatedAt, StartedAt, CompletedAt, ResultSummary, ErrorMessage,
                WorkBranch, GitCommitSha, PrUrl, PrDescription, PrId, PrProvider, PrStatus, PrStatusCheckedAt)
            VALUES (@Id, @ProjectId, @TaskId, @RepoUrl, @Branch, @Prompt, @Model,
                @Status, @ContainerId, @ContainerHost, @ContainerPort, @CredentialName,
                @CreatedBy, @CreatedAt, @StartedAt, @CompletedAt, @ResultSummary, @ErrorMessage,
                @WorkBranch, @GitCommitSha, @PrUrl, @PrDescription, @PrId, @PrProvider, @PrStatus, @PrStatusCheckedAt)
            """, job);
    }

    public async Task UpdateAsync(Job job)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            UPDATE Jobs SET
                ProjectId = @ProjectId,
                Status = @Status,
                Model = @Model,
                ContainerId = @ContainerId,
                ContainerHost = @ContainerHost,
                ContainerPort = @ContainerPort,
                CredentialName = @CredentialName,
                StartedAt = @StartedAt,
                CompletedAt = @CompletedAt,
                ResultSummary = @ResultSummary,
                ErrorMessage = @ErrorMessage,
                WorkBranch = @WorkBranch,
                GitCommitSha = @GitCommitSha,
                PrUrl = @PrUrl,
                PrDescription = @PrDescription,
                PrId = @PrId,
                PrProvider = @PrProvider,
                PrStatus = @PrStatus,
                PrStatusCheckedAt = @PrStatusCheckedAt
            WHERE Id = @Id
            """, job);
    }

    /// <summary>
    /// Git/handoff metadata only — never touches Status (avoids racing worker.completed).
    /// </summary>
    public async Task UpdateGitFieldsAsync(Job job)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            UPDATE Jobs SET
                WorkBranch = @WorkBranch,
                GitCommitSha = @GitCommitSha
            WHERE Id = @Id
            """, job);
    }

    /// <summary>
    /// Handoff summary fields only — never touches Status (avoids racing worker.completed).
    /// </summary>
    public async Task UpdateHandoffFieldsAsync(Job job)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            UPDATE Jobs SET
                ResultSummary = @ResultSummary,
                PrDescription = @PrDescription,
                WorkBranch = @WorkBranch,
                GitCommitSha = @GitCommitSha
            WHERE Id = @Id
            """, job);
    }

    /// <summary>
    /// Mark job completed and persist handoff/git fields in one write.
    /// </summary>
    public async Task CompleteWithHandoffAsync(Job job)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            UPDATE Jobs SET
                Status = @Status,
                CompletedAt = @CompletedAt,
                ResultSummary = @ResultSummary,
                PrDescription = @PrDescription,
                WorkBranch = @WorkBranch,
                GitCommitSha = @GitCommitSha,
                ErrorMessage = @ErrorMessage
            WHERE Id = @Id
            """, job);
    }
}
