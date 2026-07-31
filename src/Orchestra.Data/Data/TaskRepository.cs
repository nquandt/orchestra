using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Tasks. Every method takes an <see cref="AccessScope"/> first — see <see cref="JobRepository"/>
/// for why enforcement lives here rather than in the endpoints.
/// </summary>
public class TaskRepository
{
    private readonly IDbConnectionFactory _factory;

    public TaskRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<AgentTask?> GetByIdAsync(AccessScope scope, string id)
    {
        using var conn = _factory.CreateConnection();
        var task = await conn.QueryFirstOrDefaultAsync<AgentTask>(
            $"SELECT * FROM Tasks {ScopeSql.Where()} AND Id = @Id",
            ScopeSql.Params(scope, new { Id = id }));
        Normalize(task);
        return task;
    }

    public async Task<IEnumerable<AgentTask>> ListAsync(
        AccessScope scope,
        string? projectId = null,
        string? status = null,
        string? roleId = null,
        string? parentId = null)
    {
        // The tenant predicate leads unconditionally; the optional filters append to it. There is no
        // code path through this method that produces an unscoped query.
        var where = new List<string> { ScopeSql.Tenant() };
        var dp = ScopeSql.Params(scope);

        if (!string.IsNullOrEmpty(projectId)) { where.Add("ProjectId = @ProjectId"); dp.Add("ProjectId", projectId); }
        if (!string.IsNullOrEmpty(status))
        {
            if (!TaskStatuses.IsValid(status)) return [];
            where.Add("Status = @StatusFilter");
            dp.Add("StatusFilter", TaskStatuses.Normalize(status));
        }
        if (!string.IsNullOrEmpty(roleId))    { where.Add("RoleId = @RoleId");       dp.Add("RoleId", roleId); }
        if (!string.IsNullOrEmpty(parentId))  { where.Add("ParentId = @ParentId");   dp.Add("ParentId", parentId); }

        var whereClause = "WHERE " + string.Join(" AND ", where);

        using var conn = _factory.CreateConnection();
        var list = (await conn.QueryAsync<AgentTask>(
            $"SELECT * FROM Tasks {whereClause} ORDER BY Priority ASC, CreatedAt DESC", dp)).ToList();
        foreach (var task in list) Normalize(task);
        return list;
    }

    public async Task<int> CountChildrenAsync(AccessScope scope, string parentId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>(
            $"SELECT COUNT(*) FROM Tasks {ScopeSql.Where()} AND ParentId = @ParentId",
            ScopeSql.Params(scope, new { ParentId = parentId }));
    }

    public async Task<IEnumerable<AgentTask>> GetChildrenAsync(AccessScope scope, string parentId)
    {
        using var conn = _factory.CreateConnection();
        var list = (await conn.QueryAsync<AgentTask>(
            $"SELECT * FROM Tasks {ScopeSql.Where()} AND ParentId = @ParentId ORDER BY Priority ASC, CreatedAt DESC",
            ScopeSql.Params(scope, new { ParentId = parentId }))).ToList();
        foreach (var task in list) Normalize(task);
        return list;
    }

    public async Task CreateAsync(AccessScope scope, AgentTask task)
    {
        task.ProjectId = RootProject.Resolve(task.ProjectId);
        task.Status = TaskStatuses.Normalize(task.Status);
        (task.TenantId, task.TeamId) = ScopeSql.StampFor(scope, task.TeamId);

        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO Tasks (Id, TenantId, TeamId, ProjectId, ParentId, AssignedJobId, Title, Description,
                Status, Priority, RoleId, Mode, DependencyIds, DependencyRule,
                ResultSummary, ResultArtifacts, SessionId, GitBranch,
                ActorType, ActorId, TriggeredByJobId, Origin,
                CreatedBy, CreatedAt, StartedAt, CompletedAt)
            VALUES (@Id, @TenantId, @TeamId, @ProjectId, @ParentId, @AssignedJobId, @Title, @Description,
                @Status, @Priority, @RoleId, @Mode, @DependencyIds, @DependencyRule,
                @ResultSummary, @ResultArtifacts, @SessionId, @GitBranch,
                @ActorType, @ActorId, @TriggeredByJobId, @Origin,
                @CreatedBy, @CreatedAt, @StartedAt, @CompletedAt)
            """, task);
    }

    public async Task UpdateAsync(AccessScope scope, AgentTask task)
    {
        task.Status = TaskStatuses.Normalize(task.Status);
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync($"""
            UPDATE Tasks SET
                ProjectId = @ProjectId,
                Title = @Title,
                Status = @Status,
                AssignedJobId = @AssignedJobId,
                RoleId = @RoleId,
                Priority = @Priority,
                Mode = @Mode,
                Description = @Description,
                ResultSummary = @ResultSummary,
                ResultArtifacts = @ResultArtifacts,
                SessionId = @SessionId,
                GitBranch = @GitBranch,
                StartedAt = @StartedAt,
                CompletedAt = @CompletedAt
            {ScopeSql.Where()} AND Id = @Id
            """, ScopeSql.Params(scope, task));
    }

    private static void Normalize(AgentTask? task)
    {
        if (task is null) return;
        task.Status = TaskStatuses.Normalize(task.Status);
    }
}
