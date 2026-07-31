using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// The repo registry and project repo sets. Every method takes an <see cref="AccessScope"/> first —
/// see <see cref="JobRepository"/> for why enforcement lives here rather than in the endpoints.
/// </summary>
public class RepoRepository
{
    private readonly IDbConnectionFactory _factory;

    public RepoRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<Repo?> GetByIdAsync(AccessScope scope, string id)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Repo>(
            $"SELECT r.* FROM Repos r {ScopeSql.WhereRepoRead(scope, "r")} AND r.Id = @Id",
            ScopeSql.Params(scope, new { Id = id }));
    }

    public async Task<Repo?> GetByNameAsync(AccessScope scope, string name)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Repo>(
            $"SELECT r.* FROM Repos r {ScopeSql.WhereRepoRead(scope, "r")} AND r.Name = @Name",
            ScopeSql.Params(scope, new { Name = name }));
    }

    public async Task<IEnumerable<Repo>> ListAsync(AccessScope scope)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<Repo>(
            $"SELECT r.* FROM Repos r {ScopeSql.WhereRepoRead(scope, "r")} ORDER BY r.Name",
            ScopeSql.Params(scope));
    }

    public async Task CreateAsync(AccessScope scope, Repo repo)
    {
        (repo.TenantId, repo.TeamId) = ScopeSql.StampFor(scope, repo.TeamId);

        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO Repos (Id, TenantId, TeamId, Name, Url, DefaultBranch, CredentialName, Provider, Description, CreatedAt)
            VALUES (@Id, @TenantId, @TeamId, @Name, @Url, @DefaultBranch, @CredentialName, @Provider, @Description, @CreatedAt)
            """, repo);
    }

    public async Task UpdateAsync(AccessScope scope, Repo repo)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync($"""
            UPDATE Repos SET Name = @Name, Url = @Url, DefaultBranch = @DefaultBranch,
                CredentialName = @CredentialName, Provider = @Provider, Description = @Description
            {ScopeSql.Where()} AND Id = @Id
            """, ScopeSql.Params(scope, repo));
    }

    public async Task DeleteAsync(AccessScope scope, string id)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync(
            $"""
            DELETE FROM ProjectRepos {ScopeSql.Where()} AND RepoId = @Id;
            DELETE FROM Repos {ScopeSql.Where()} AND Id = @Id;
            """,
            ScopeSql.Params(scope, new { Id = id }));
    }

    // --- Project repo sets ---

    public async Task<List<Repo>> GetForProjectAsync(AccessScope scope, string projectId)
    {
        using var conn = _factory.CreateConnection();
        // Both sides of the join are scoped: a repo row and its link row must belong to the tenant,
        // and the repo must additionally be readable by this caller.
        var repos = await conn.QueryAsync<Repo>($"""
            SELECT r.* FROM Repos r
            JOIN ProjectRepos pr ON pr.RepoId = r.Id AND pr.TenantId = r.TenantId
            WHERE ({ScopeSql.RepoRead(scope, "r")}) AND pr.ProjectId = @ProjectId
            ORDER BY r.Name
            """, ScopeSql.Params(scope, new { ProjectId = projectId }));
        return repos.ToList();
    }

    public async Task<Dictionary<string, List<string>>> GetRepoIdsByProjectAsync(AccessScope scope)
    {
        using var conn = _factory.CreateConnection();
        var rows = await conn.QueryAsync<(string ProjectId, string RepoId)>(
            $"SELECT ProjectId, RepoId FROM ProjectRepos {ScopeSql.Where()}",
            ScopeSql.Params(scope));
        return rows.GroupBy(r => r.ProjectId)
            .ToDictionary(g => g.Key, g => g.Select(r => r.RepoId).ToList());
    }

    public async Task SetProjectReposAsync(AccessScope scope, string projectId, IEnumerable<string> repoIds)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync(
            $"DELETE FROM ProjectRepos {ScopeSql.Where()} AND ProjectId = @ProjectId",
            ScopeSql.Params(scope, new { ProjectId = projectId }));
        foreach (var repoId in repoIds.Distinct())
            await conn.ExecuteAsync(
                "INSERT INTO ProjectRepos (TenantId, ProjectId, RepoId) VALUES (@ScopeTenantId, @ProjectId, @RepoId)",
                ScopeSql.Params(scope, new { ProjectId = projectId, RepoId = repoId }));
    }

    public async Task<int> CountProjectLinksAsync(AccessScope scope, string repoId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>(
            $"SELECT COUNT(*) FROM ProjectRepos {ScopeSql.Where()} AND RepoId = @RepoId",
            ScopeSql.Params(scope, new { RepoId = repoId }));
    }
}
