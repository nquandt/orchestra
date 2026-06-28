using Dapper;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Data;

public class TaskRepository
{
    private readonly IDbConnectionFactory _factory;

    public TaskRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<AgentTask?> GetByIdAsync(string id)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<AgentTask>(
            "SELECT * FROM Tasks WHERE Id = @Id", new { Id = id });
    }

    public async Task<IEnumerable<AgentTask>> ListAsync(
        string? projectId = null,
        string? status = null,
        string? roleId = null,
        string? parentId = null)
    {
        var where = new List<string>();
        var p = new DynamicParameters();

        if (!string.IsNullOrEmpty(projectId)) { where.Add("ProjectId = @ProjectId"); p.Add("ProjectId", projectId); }
        if (!string.IsNullOrEmpty(status))    { where.Add("Status = @Status");       p.Add("Status", status); }
        if (!string.IsNullOrEmpty(roleId))    { where.Add("RoleId = @RoleId");       p.Add("RoleId", roleId); }
        if (!string.IsNullOrEmpty(parentId))  { where.Add("ParentId = @ParentId");   p.Add("ParentId", parentId); }

        var whereClause = where.Count > 0 ? "WHERE " + string.Join(" AND ", where) : "";

        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<AgentTask>(
            $"SELECT * FROM Tasks {whereClause} ORDER BY Priority ASC, CreatedAt DESC", p);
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
        return await conn.QueryAsync<AgentTask>(
            "SELECT * FROM Tasks WHERE ParentId = @ParentId ORDER BY Priority ASC, CreatedAt DESC",
            new { ParentId = parentId });
    }

    public async Task CreateAsync(AgentTask task)
    {
        task.ProjectId = RootProject.Resolve(task.ProjectId);
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO Tasks (Id, ProjectId, ParentId, AssignedJobId, Title, Description,
                Status, Priority, RoleId, Mode, DependencyIds, DependencyRule,
                ResultSummary, ResultArtifacts, SessionId, GitBranch,
                CreatedBy, CreatedAt, StartedAt, CompletedAt)
            VALUES (@Id, @ProjectId, @ParentId, @AssignedJobId, @Title, @Description,
                @Status, @Priority, @RoleId, @Mode, @DependencyIds, @DependencyRule,
                @ResultSummary, @ResultArtifacts, @SessionId, @GitBranch,
                @CreatedBy, @CreatedAt, @StartedAt, @CompletedAt)
            """, task);
    }

    public async Task UpdateAsync(AgentTask task)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            UPDATE Tasks SET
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
}
