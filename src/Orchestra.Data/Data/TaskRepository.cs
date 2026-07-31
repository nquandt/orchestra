using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

public class TaskRepository
{
    private readonly IDbConnectionFactory _factory;

    public TaskRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<AgentTask?> GetByIdAsync(string id)
    {
        using var conn = _factory.CreateConnection();
        var task = await conn.QueryFirstOrDefaultAsync<AgentTask>(
            "SELECT * FROM Tasks WHERE Id = @Id", new { Id = id });
        Normalize(task);
        return task;
    }

    public async Task<IEnumerable<AgentTask>> ListAsync(
        string? projectId = null,
        string? status = null,
        string? roleId = null,
        string? parentId = null)
    {
        var where = new List<string>();
        var dp = new DynamicParameters();

        if (!string.IsNullOrEmpty(projectId)) { where.Add("ProjectId = @ProjectId"); dp.Add("ProjectId", projectId); }
        if (!string.IsNullOrEmpty(status))
        {
            if (!TaskStatuses.IsValid(status)) return [];
            where.Add("Status = @StatusFilter");
            dp.Add("StatusFilter", TaskStatuses.Normalize(status));
        }
        if (!string.IsNullOrEmpty(roleId))    { where.Add("RoleId = @RoleId");       dp.Add("RoleId", roleId); }
        if (!string.IsNullOrEmpty(parentId))  { where.Add("ParentId = @ParentId");   dp.Add("ParentId", parentId); }

        var whereClause = where.Count > 0 ? "WHERE " + string.Join(" AND ", where) : "";

        using var conn = _factory.CreateConnection();
        var list = (await conn.QueryAsync<AgentTask>(
            $"SELECT * FROM Tasks {whereClause} ORDER BY Priority ASC, CreatedAt DESC", dp)).ToList();
        foreach (var task in list) Normalize(task);
        return list;
    }

    public async Task<int> CountChildrenAsync(string parentId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>(
            "SELECT COUNT(*) FROM Tasks WHERE ParentId = @ParentId",
            new { ParentId = parentId });
    }

    public async Task<IEnumerable<AgentTask>> GetChildrenAsync(string parentId)
    {
        using var conn = _factory.CreateConnection();
        var list = (await conn.QueryAsync<AgentTask>(
            "SELECT * FROM Tasks WHERE ParentId = @ParentId ORDER BY Priority ASC, CreatedAt DESC",
            new { ParentId = parentId })).ToList();
        foreach (var task in list) Normalize(task);
        return list;
    }

    public async Task CreateAsync(AgentTask task)
    {
        task.ProjectId = RootProject.Resolve(task.ProjectId);
        task.Status = TaskStatuses.Normalize(task.Status);
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO Tasks (Id, ProjectId, ParentId, AssignedJobId, Title, Description,
                Status, Priority, RoleId, Mode, DependencyIds, DependencyRule,
                ResultSummary, ResultArtifacts, SessionId, GitBranch,
                ActorType, ActorId, TriggeredByJobId, Origin,
                CreatedBy, CreatedAt, StartedAt, CompletedAt)
            VALUES (@Id, @ProjectId, @ParentId, @AssignedJobId, @Title, @Description,
                @Status, @Priority, @RoleId, @Mode, @DependencyIds, @DependencyRule,
                @ResultSummary, @ResultArtifacts, @SessionId, @GitBranch,
                @ActorType, @ActorId, @TriggeredByJobId, @Origin,
                @CreatedBy, @CreatedAt, @StartedAt, @CompletedAt)
            """, task);
    }

    public async Task UpdateAsync(AgentTask task)
    {
        task.Status = TaskStatuses.Normalize(task.Status);
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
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
            WHERE Id = @Id
            """, task);
    }

    private static void Normalize(AgentTask? task)
    {
        if (task is null) return;
        task.Status = TaskStatuses.Normalize(task.Status);
    }
}
