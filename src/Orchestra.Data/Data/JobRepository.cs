using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

public class JobRepository
{
    private readonly IDbConnectionFactory _factory;

    public JobRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<Job?> GetByIdAsync(string id)
    {
        using var conn = _factory.CreateConnection();
        var job = await conn.QueryFirstOrDefaultAsync<Job>(
            "SELECT * FROM Jobs WHERE Id = @Id", new { Id = id });
        Normalize(job);
        return job;
    }

    public async Task<IReadOnlyDictionary<string, Job>> GetByIdsAsync(IEnumerable<string> ids)
    {
        var list = ids.Where(id => !string.IsNullOrEmpty(id)).Distinct().ToArray();
        if (list.Length == 0)
            return new Dictionary<string, Job>();

        using var conn = _factory.CreateConnection();
        var jobs = await conn.QueryAsync<Job>(
            "SELECT * FROM Jobs WHERE Id IN @Ids", new { Ids = list });
        foreach (var job in jobs) Normalize(job);
        return jobs.ToDictionary(j => j.Id);
    }

    public async Task<IEnumerable<Job>> ListByTaskIdAsync(string taskId, int limit = 50)
    {
        using var conn = _factory.CreateConnection();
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
        using var conn = _factory.CreateConnection();
        var job = await conn.QueryFirstOrDefaultAsync<Job>(
            """
            SELECT TOP 1 * FROM Jobs
            WHERE TaskId = @TaskId AND Status IN @Statuses
            ORDER BY CreatedAt DESC
            """,
            new { TaskId = taskId, Statuses = JobStatuses.Active });
        Normalize(job);
        return job;
    }

    /// <summary>Count of jobs in an active status, optionally scoped to one project.</summary>
    public async Task<int> CountActiveAsync(string? projectId = null)
    {
        using var conn = _factory.CreateConnection();
        if (string.IsNullOrEmpty(projectId))
            return await conn.ExecuteScalarAsync<int>(
                "SELECT COUNT(*) FROM Jobs WHERE Status IN @Statuses",
                new { Statuses = JobStatuses.Active });
        return await conn.ExecuteScalarAsync<int>(
            "SELECT COUNT(*) FROM Jobs WHERE Status IN @Statuses AND ProjectId = @ProjectId",
            new { Statuses = JobStatuses.Active, ProjectId = projectId });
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

        return await conn.QueryAsync<Job>(
            """
            SELECT * FROM Jobs
            WHERE IsArchived = 0 OR IsArchived IS NULL
            ORDER BY CreatedAt DESC
            OFFSET 0 ROWS FETCH NEXT @Limit ROWS ONLY
            """,
            new { Limit = limit });
    }

    public async Task<IEnumerable<Job>> ListOrderedAsync(int limit = 100, bool includeArchived = false)
    {
        return await ListAsync(limit, includeArchived);
    }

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
        job.Status = JobStatuses.Normalize(job.Status);
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO Jobs (Id, ProjectId, TaskId, RepoUrl, Branch, Prompt, Model,
                Status, ContainerId, ContainerHost, ContainerPort, CredentialName,
                ActorType, ActorId, TriggeredByJobId, Origin,
                CreatedBy, CreatedAt, StartedAt, CompletedAt, ResultSummary, ErrorMessage,
                WorkBranch, GitCommitSha, PrUrl, PrDescription, PrId, PrProvider, PrStatus, PrStatusCheckedAt, SessionKind, ReposJson)
            VALUES (@Id, @ProjectId, @TaskId, @RepoUrl, @Branch, @Prompt, @Model,
                @Status, @ContainerId, @ContainerHost, @ContainerPort, @CredentialName,
                @ActorType, @ActorId, @TriggeredByJobId, @Origin,
                @CreatedBy, @CreatedAt, @StartedAt, @CompletedAt, @ResultSummary, @ErrorMessage,
                @WorkBranch, @GitCommitSha, @PrUrl, @PrDescription, @PrId, @PrProvider, @PrStatus, @PrStatusCheckedAt, @SessionKind, @ReposJson)
            """, job);
    }

    public async Task UpdateAsync(Job job)
    {
        job.Status = JobStatuses.Normalize(job.Status);
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            UPDATE Jobs SET
                ProjectId = @ProjectId,
                Branch = @Branch,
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
                PrStatusCheckedAt = @PrStatusCheckedAt,
                SessionKind = @SessionKind,
                ReposJson = @ReposJson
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
        job.Status = JobStatuses.Normalize(job.Status);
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

    /// <summary>
    /// Atomically adds one turn's token usage to the job's running total and recomputes CostUsd
    /// from the job's current Model. Safe to call repeatedly as turns complete.
    /// </summary>
    public async Task IncrementUsageAsync(string jobId, long inputTokens, long outputTokens, long cacheReadTokens, long cacheWriteTokens)
    {
        using var conn = _factory.CreateConnection();
        var model = await conn.ExecuteScalarAsync<string?>(
            "SELECT Model FROM Jobs WHERE Id = @Id", new { Id = jobId });
        await conn.ExecuteAsync("""
            UPDATE Jobs SET
                InputTokens = InputTokens + @InputTokens,
                OutputTokens = OutputTokens + @OutputTokens,
                CacheReadTokens = CacheReadTokens + @CacheReadTokens,
                CacheWriteTokens = CacheWriteTokens + @CacheWriteTokens,
                CostUsd = CostUsd + @DeltaCostUsd
            WHERE Id = @Id
            """,
            new
            {
                Id = jobId,
                InputTokens = inputTokens,
                OutputTokens = outputTokens,
                CacheReadTokens = cacheReadTokens,
                CacheWriteTokens = cacheWriteTokens,
                DeltaCostUsd = ModelPricing.ComputeCostUsd(model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens),
            });
    }

    /// <summary>Sum of Jobs.CostUsd/tokens for a task (a task can span multiple jobs/sessions).</summary>
    public async Task<JobUsageTotals> GetUsageTotalsByTaskIdAsync(string taskId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<JobUsageTotals>(
            """
            SELECT
                ISNULL(SUM(InputTokens), 0) AS InputTokens,
                ISNULL(SUM(OutputTokens), 0) AS OutputTokens,
                ISNULL(SUM(CacheReadTokens), 0) AS CacheReadTokens,
                ISNULL(SUM(CacheWriteTokens), 0) AS CacheWriteTokens,
                ISNULL(SUM(CostUsd), 0) AS CostUsd
            FROM Jobs WHERE TaskId = @TaskId
            """, new { TaskId = taskId }) ?? new JobUsageTotals();
    }

    /// <summary>Sum of Jobs.CostUsd/tokens for a project, across all of that project's jobs.</summary>
    public async Task<JobUsageTotals> GetUsageTotalsByProjectIdAsync(string projectId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<JobUsageTotals>(
            """
            SELECT
                ISNULL(SUM(InputTokens), 0) AS InputTokens,
                ISNULL(SUM(OutputTokens), 0) AS OutputTokens,
                ISNULL(SUM(CacheReadTokens), 0) AS CacheReadTokens,
                ISNULL(SUM(CacheWriteTokens), 0) AS CacheWriteTokens,
                ISNULL(SUM(CostUsd), 0) AS CostUsd
            FROM Jobs WHERE ProjectId = @ProjectId
            """, new { ProjectId = projectId }) ?? new JobUsageTotals();
    }

    /// <summary>
    /// Recorded spend for one actor over a rolling window, used by budget enforcement.
    ///
    /// This is only the RECORDED half of the check: CostUsd is written at job completion, so a naive
    /// comparison against it lets N concurrent jobs each pass and collectively overshoot. The
    /// in-flight commitment is added by the caller (see SpendLimitEnforcer).
    /// </summary>
    public async Task<decimal> SumCostByActorAsync(string tenantId, string actorId, DateTime since)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<decimal>("""
            SELECT ISNULL(SUM(CostUsd), 0)
            FROM Jobs
            WHERE TenantId = @TenantId AND ActorId = @ActorId AND CreatedAt >= @Since
            """, new { TenantId = tenantId, ActorId = actorId, Since = since });
    }

    /// <summary>Recorded spend for a whole tenant over a rolling window.</summary>
    public async Task<decimal> SumCostByTenantAsync(string tenantId, DateTime since)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<decimal>("""
            SELECT ISNULL(SUM(CostUsd), 0)
            FROM Jobs
            WHERE TenantId = @TenantId AND CreatedAt >= @Since
            """, new { TenantId = tenantId, Since = since });
    }

    /// <summary>Jobs an actor has created since a cut-off, for MaxJobsPerDay.</summary>
    public async Task<int> CountByActorSinceAsync(string tenantId, string actorId, DateTime since)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>("""
            SELECT COUNT(*)
            FROM Jobs
            WHERE TenantId = @TenantId AND ActorId = @ActorId AND CreatedAt >= @Since
            """, new { TenantId = tenantId, ActorId = actorId, Since = since });
    }

    /// <summary>Jobs a tenant has created since a cut-off, for tenant-scope MaxJobsPerDay.</summary>
    public async Task<int> CountByTenantSinceAsync(string tenantId, DateTime since)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>("""
            SELECT COUNT(*)
            FROM Jobs
            WHERE TenantId = @TenantId AND CreatedAt >= @Since
            """, new { TenantId = tenantId, Since = since });
    }

    /// <summary>
    /// Currently active jobs for an actor. Feeds the in-flight commitment term of the budget check
    /// and enforces MaxConcurrentJobs.
    /// </summary>
    public async Task<int> CountActiveByActorAsync(string tenantId, string actorId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>("""
            SELECT COUNT(*)
            FROM Jobs
            WHERE TenantId = @TenantId AND ActorId = @ActorId AND Status IN @Statuses
            """, new { TenantId = tenantId, ActorId = actorId, Statuses = JobStatuses.Active });
    }

    /// <summary>Currently active jobs across a tenant.</summary>
    public async Task<int> CountActiveByTenantAsync(string tenantId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>("""
            SELECT COUNT(*)
            FROM Jobs
            WHERE TenantId = @TenantId AND Status IN @Statuses
            """, new { TenantId = tenantId, Statuses = JobStatuses.Active });
    }

    private static void Normalize(Job? job)
    {
        if (job is null) return;
        job.Status = JobStatuses.Normalize(job.Status);
    }
}
