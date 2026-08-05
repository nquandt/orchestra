using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Jobs — and sessions, which are Jobs rows with SessionKind='remote'.
///
/// Every method takes an <see cref="AccessScope"/> first. That is the enforcement point for tenancy
/// (invariant I-3): the Processor and worker share this class and have no HttpContext, so a check in
/// an endpoint would not cover them. A missing scope is a compile error; a missing endpoint check
/// would have been a silent leak.
/// </summary>
public class JobRepository
{
    private readonly IDbConnectionFactory _factory;

    public JobRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<Job?> GetByIdAsync(AccessScope scope, string id)
    {
        using var conn = _factory.CreateConnection();
        var job = await conn.QueryFirstOrDefaultAsync<Job>(
            $"SELECT j.* FROM Jobs j {ScopeSql.WhereJobRead(scope, "j")} AND j.Id = @Id",
            ScopeSql.Params(scope, new { Id = id }));
        Normalize(job);
        return job;
    }

    /// <summary>
    /// Tenant-scoped fetch that skips the row-level readability rules.
    ///
    /// <para>Exists for the one case the readable path cannot serve: distinguishing "no such job" from
    /// "a job you may not read but may be permitted to act on". Endpoints use it to choose between 404
    /// and 403 — see <c>SessionAuthorization</c> — and it must never be the source of a row returned to
    /// a caller. Tenancy still applies: this widens principal checks, never the tenant.</para>
    /// </summary>
    public async Task<Job?> GetByIdUncheckedAsync(AccessScope scope, string id)
    {
        using var conn = _factory.CreateConnection();
        var job = await conn.QueryFirstOrDefaultAsync<Job>(
            $"SELECT * FROM Jobs {ScopeSql.Where()} AND Id = @Id",
            ScopeSql.Params(scope, new { Id = id }));
        Normalize(job);
        return job;
    }

    public async Task<IReadOnlyDictionary<string, Job>> GetByIdsAsync(AccessScope scope, IEnumerable<string> ids)
    {
        var list = ids.Where(id => !string.IsNullOrEmpty(id)).Distinct().ToArray();
        if (list.Length == 0)
            return new Dictionary<string, Job>();

        using var conn = _factory.CreateConnection();
        var jobs = await conn.QueryAsync<Job>(
            $"SELECT j.* FROM Jobs j {ScopeSql.WhereJobRead(scope, "j")} AND j.Id IN @Ids",
            ScopeSql.Params(scope, new { Ids = list }));
        foreach (var job in jobs) Normalize(job);
        return jobs.ToDictionary(j => j.Id);
    }

    public async Task<IEnumerable<Job>> ListByTaskIdAsync(AccessScope scope, string taskId, int limit = 50)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<Job>(
            $"""
            SELECT j.* FROM Jobs j {ScopeSql.WhereJobRead(scope, "j")} AND j.TaskId = @TaskId
            ORDER BY j.CreatedAt DESC
            OFFSET 0 ROWS FETCH NEXT @Limit ROWS ONLY
            """,
            ScopeSql.Params(scope, new { TaskId = taskId, Limit = limit }));
    }

    public async Task<Job?> GetActiveByTaskIdAsync(AccessScope scope, string taskId)
    {
        using var conn = _factory.CreateConnection();
        var job = await conn.QueryFirstOrDefaultAsync<Job>(
            $"""
            SELECT TOP 1 j.* FROM Jobs j
            {ScopeSql.WhereJobRead(scope, "j")} AND j.TaskId = @TaskId AND j.Status IN @Statuses
            ORDER BY j.CreatedAt DESC
            """,
            ScopeSql.Params(scope, new { TaskId = taskId, Statuses = JobStatuses.Active }));
        Normalize(job);
        return job;
    }

    /// <summary>Count of jobs in an active status, optionally scoped to one project.</summary>
    public async Task<int> CountActiveAsync(AccessScope scope, string? projectId = null)
    {
        using var conn = _factory.CreateConnection();
        if (string.IsNullOrEmpty(projectId))
            return await conn.ExecuteScalarAsync<int>(
                $"SELECT COUNT(*) FROM Jobs {ScopeSql.Where()} AND Status IN @Statuses",
                ScopeSql.Params(scope, new { Statuses = JobStatuses.Active }));
        return await conn.ExecuteScalarAsync<int>(
            $"SELECT COUNT(*) FROM Jobs {ScopeSql.Where()} AND Status IN @Statuses AND ProjectId = @ProjectId",
            ScopeSql.Params(scope, new { Statuses = JobStatuses.Active, ProjectId = projectId }));
    }

    public async Task<IEnumerable<Job>> ListAsync(AccessScope scope, int limit = 100, bool includeArchived = false)
    {
        using var conn = _factory.CreateConnection();
        // Both branches are self-contained and already parenthesised where they disjoin — the readable
        // predicate is AND-ed onto the outside, never interleaved with this OR.
        var archivedPredicate = includeArchived
            ? "j.IsArchived = 1"
            : "(j.IsArchived = 0 OR j.IsArchived IS NULL)";

        return await conn.QueryAsync<Job>(
            $"""
            SELECT j.* FROM Jobs j
            {ScopeSql.WhereJobRead(scope, "j")} AND {archivedPredicate}
            ORDER BY j.CreatedAt DESC
            OFFSET 0 ROWS FETCH NEXT @Limit ROWS ONLY
            """,
            ScopeSql.Params(scope, new { Limit = limit }));
    }

    public async Task<IEnumerable<Job>> ListOrderedAsync(AccessScope scope, int limit = 100, bool includeArchived = false)
    {
        return await ListAsync(scope, limit, includeArchived);
    }

    public async Task<bool> SetArchivedAsync(AccessScope scope, string id, bool archived)
    {
        using var conn = _factory.CreateConnection();
        var rows = await conn.ExecuteAsync(
            $"UPDATE Jobs SET IsArchived = @Archived {ScopeSql.Where()} AND Id = @Id",
            ScopeSql.Params(scope, new { Id = id, Archived = archived }));
        return rows > 0;
    }

    /// <summary>
    /// Changes a row's visibility.
    ///
    /// <para>Deliberately a method of its own rather than a field on <see cref="UpdateAsync"/>: visibility
    /// is an authority change, it is audited, and only the session creator may make it. Folding it into
    /// the general update would let any code path that touches a job widen it by accident.</para>
    /// </summary>
    public async Task<bool> SetVisibilityAsync(AccessScope scope, string id, string visibility)
    {
        var normalized = Visibilities.NormalizeForJob(visibility)
            ?? throw new ArgumentException($"'{visibility}' is not a job visibility.", nameof(visibility));

        using var conn = _factory.CreateConnection();
        var rows = await conn.ExecuteAsync(
            $"UPDATE Jobs SET Visibility = @Visibility {ScopeSql.Where()} AND Id = @Id",
            ScopeSql.Params(scope, new { Id = id, Visibility = normalized }));
        return rows > 0;
    }

    public async Task CreateAsync(AccessScope scope, Job job)
    {
        job.Status = JobStatuses.Normalize(job.Status);
        (job.TenantId, job.TeamId) = ScopeSql.StampFor(scope, job.TeamId);

        // Visibility defaults key on the ACTOR, not the row type (ADR-16 decision 7). A session is a
        // Jobs row, so keying on SessionKind would give a person's transcript and an agent's transcript
        // the same default — and either choice would be wrong for one of them. A caller that set
        // Visibility explicitly keeps it; the endpoint is what decides whether they were allowed to.
        job.Visibility = Visibilities.NormalizeForJob(job.Visibility)
            ?? Visibilities.DefaultForActor(job.ActorType);

        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO Jobs (Id, TenantId, TeamId, ProjectId, TaskId, RepoUrl, Branch, Prompt, Model,
                Status, ContainerId, ContainerHost, ContainerPort, CredentialName,
                ActorType, ActorId, TriggeredByJobId, Origin, Visibility,
                CreatedBy, CreatedAt, StartedAt, CompletedAt, ResultSummary, ErrorMessage,
                WorkBranch, GitCommitSha, PrUrl, PrDescription, PrId, PrProvider, PrStatus, PrStatusCheckedAt, SessionKind, ReposJson, AutoPush, Harness, AgentMode)
            VALUES (@Id, @TenantId, @TeamId, @ProjectId, @TaskId, @RepoUrl, @Branch, @Prompt, @Model,
                @Status, @ContainerId, @ContainerHost, @ContainerPort, @CredentialName,
                @ActorType, @ActorId, @TriggeredByJobId, @Origin, @Visibility,
                @CreatedBy, @CreatedAt, @StartedAt, @CompletedAt, @ResultSummary, @ErrorMessage,
                @WorkBranch, @GitCommitSha, @PrUrl, @PrDescription, @PrId, @PrProvider, @PrStatus, @PrStatusCheckedAt, @SessionKind, @ReposJson, @AutoPush, @Harness, @AgentMode)
            """, job);
    }

    public async Task UpdateAsync(AccessScope scope, Job job)
    {
        job.Status = JobStatuses.Normalize(job.Status);
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync($"""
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
            {ScopeSql.Where()} AND Id = @Id
            """, ScopeSql.Params(scope, job));
    }

    /// <summary>
    /// Git/handoff metadata only — never touches Status (avoids racing worker.completed).
    /// </summary>
    public async Task UpdateGitFieldsAsync(AccessScope scope, Job job)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync($"""
            UPDATE Jobs SET
                WorkBranch = @WorkBranch,
                GitCommitSha = @GitCommitSha
            {ScopeSql.Where()} AND Id = @Id
            """, ScopeSql.Params(scope, job));
    }

    /// <summary>
    /// Handoff summary fields only — never touches Status (avoids racing worker.completed).
    /// </summary>
    public async Task UpdateHandoffFieldsAsync(AccessScope scope, Job job)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync($"""
            UPDATE Jobs SET
                ResultSummary = @ResultSummary,
                PrDescription = @PrDescription,
                WorkBranch = @WorkBranch,
                GitCommitSha = @GitCommitSha
            {ScopeSql.Where()} AND Id = @Id
            """, ScopeSql.Params(scope, job));
    }

    /// <summary>
    /// Mark job completed and persist handoff/git fields in one write.
    /// </summary>
    public async Task CompleteWithHandoffAsync(AccessScope scope, Job job)
    {
        job.Status = JobStatuses.Normalize(job.Status);
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync($"""
            UPDATE Jobs SET
                Status = @Status,
                CompletedAt = @CompletedAt,
                ResultSummary = @ResultSummary,
                PrDescription = @PrDescription,
                WorkBranch = @WorkBranch,
                GitCommitSha = @GitCommitSha,
                ErrorMessage = @ErrorMessage
            {ScopeSql.Where()} AND Id = @Id
            """, ScopeSql.Params(scope, job));
    }

    /// <summary>
    /// Atomically adds one turn's token usage to the job's running total and recomputes CostUsd
    /// from the job's current Model. Safe to call repeatedly as turns complete.
    /// </summary>
    public async Task IncrementUsageAsync(AccessScope scope, string jobId, long inputTokens, long outputTokens, long cacheReadTokens, long cacheWriteTokens)
    {
        using var conn = _factory.CreateConnection();
        var model = await conn.ExecuteScalarAsync<string?>(
            $"SELECT Model FROM Jobs {ScopeSql.Where()} AND Id = @Id",
            ScopeSql.Params(scope, new { Id = jobId }));
        await conn.ExecuteAsync($"""
            UPDATE Jobs SET
                InputTokens = InputTokens + @InputTokens,
                OutputTokens = OutputTokens + @OutputTokens,
                CacheReadTokens = CacheReadTokens + @CacheReadTokens,
                CacheWriteTokens = CacheWriteTokens + @CacheWriteTokens,
                CostUsd = CostUsd + @DeltaCostUsd
            {ScopeSql.Where()} AND Id = @Id
            """,
            ScopeSql.Params(scope, new
            {
                Id = jobId,
                InputTokens = inputTokens,
                OutputTokens = outputTokens,
                CacheReadTokens = cacheReadTokens,
                CacheWriteTokens = cacheWriteTokens,
                DeltaCostUsd = ModelPricing.ComputeCostUsd(model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens),
            }));
    }

    /// <summary>Sum of Jobs.CostUsd/tokens for a task (a task can span multiple jobs/sessions).</summary>
    public async Task<JobUsageTotals> GetUsageTotalsByTaskIdAsync(AccessScope scope, string taskId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<JobUsageTotals>(
            $"""
            SELECT
                ISNULL(SUM(InputTokens), 0) AS InputTokens,
                ISNULL(SUM(OutputTokens), 0) AS OutputTokens,
                ISNULL(SUM(CacheReadTokens), 0) AS CacheReadTokens,
                ISNULL(SUM(CacheWriteTokens), 0) AS CacheWriteTokens,
                ISNULL(SUM(CostUsd), 0) AS CostUsd
            FROM Jobs {ScopeSql.Where()} AND TaskId = @TaskId
            """, ScopeSql.Params(scope, new { TaskId = taskId })) ?? new JobUsageTotals();
    }

    /// <summary>Sum of Jobs.CostUsd/tokens for a project, across all of that project's jobs.</summary>
    public async Task<JobUsageTotals> GetUsageTotalsByProjectIdAsync(AccessScope scope, string projectId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<JobUsageTotals>(
            $"""
            SELECT
                ISNULL(SUM(InputTokens), 0) AS InputTokens,
                ISNULL(SUM(OutputTokens), 0) AS OutputTokens,
                ISNULL(SUM(CacheReadTokens), 0) AS CacheReadTokens,
                ISNULL(SUM(CacheWriteTokens), 0) AS CacheWriteTokens,
                ISNULL(SUM(CostUsd), 0) AS CostUsd
            FROM Jobs {ScopeSql.Where()} AND ProjectId = @ProjectId
            """, ScopeSql.Params(scope, new { ProjectId = projectId })) ?? new JobUsageTotals();
    }

    /// <summary>
    /// Recorded spend for one actor over a rolling window, used by budget enforcement.
    ///
    /// This is only the RECORDED half of the check: CostUsd is written at job completion, so a naive
    /// comparison against it lets N concurrent jobs each pass and collectively overshoot. The
    /// in-flight commitment is added by the caller (see SpendLimitEnforcer).
    /// </summary>
    public async Task<decimal> SumCostByActorAsync(AccessScope scope, string actorId, DateTime since)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<decimal>($"""
            SELECT ISNULL(SUM(CostUsd), 0)
            FROM Jobs
            {ScopeSql.Where()} AND ActorId = @ActorId AND CreatedAt >= @Since
            """, ScopeSql.Params(scope, new { ActorId = actorId, Since = since }));
    }

    /// <summary>Recorded spend for a whole tenant over a rolling window.</summary>
    public async Task<decimal> SumCostByTenantAsync(AccessScope scope, DateTime since)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<decimal>($"""
            SELECT ISNULL(SUM(CostUsd), 0)
            FROM Jobs
            {ScopeSql.Where()} AND CreatedAt >= @Since
            """, ScopeSql.Params(scope, new { Since = since }));
    }

    /// <summary>Jobs an actor has created since a cut-off, for MaxJobsPerDay.</summary>
    public async Task<int> CountByActorSinceAsync(AccessScope scope, string actorId, DateTime since)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>($"""
            SELECT COUNT(*)
            FROM Jobs
            {ScopeSql.Where()} AND ActorId = @ActorId AND CreatedAt >= @Since
            """, ScopeSql.Params(scope, new { ActorId = actorId, Since = since }));
    }

    /// <summary>Jobs a tenant has created since a cut-off, for tenant-scope MaxJobsPerDay.</summary>
    public async Task<int> CountByTenantSinceAsync(AccessScope scope, DateTime since)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>($"""
            SELECT COUNT(*)
            FROM Jobs
            {ScopeSql.Where()} AND CreatedAt >= @Since
            """, ScopeSql.Params(scope, new { Since = since }));
    }

    /// <summary>
    /// Currently active jobs for an actor. Feeds the in-flight commitment term of the budget check
    /// and enforces MaxConcurrentJobs.
    /// </summary>
    public async Task<int> CountActiveByActorAsync(AccessScope scope, string actorId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>($"""
            SELECT COUNT(*)
            FROM Jobs
            {ScopeSql.Where()} AND ActorId = @ActorId AND Status IN @Statuses
            """, ScopeSql.Params(scope, new { ActorId = actorId, Statuses = JobStatuses.Active }));
    }

    /// <summary>Currently active jobs across a tenant.</summary>
    public async Task<int> CountActiveByTenantAsync(AccessScope scope)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>($"""
            SELECT COUNT(*)
            FROM Jobs
            {ScopeSql.Where()} AND Status IN @Statuses
            """, ScopeSql.Params(scope, new { Statuses = JobStatuses.Active }));
    }

    private static void Normalize(Job? job)
    {
        if (job is null) return;
        job.Status = JobStatuses.Normalize(job.Status);
    }
}
