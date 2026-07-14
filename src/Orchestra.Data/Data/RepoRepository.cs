using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

public class RepoRepository
{
    private readonly IDbConnectionFactory _factory;

    public RepoRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<Repo?> GetByIdAsync(string id)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Repo>(
            "SELECT * FROM Repos WHERE Id = @Id", new { Id = id });
    }

    public async Task<Repo?> GetByNameAsync(string name)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Repo>(
            "SELECT * FROM Repos WHERE Name = @Name", new { Name = name });
    }

    public async Task<IEnumerable<Repo>> ListAsync()
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<Repo>("SELECT * FROM Repos ORDER BY Name");
    }

    public async Task CreateAsync(Repo repo)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO Repos (Id, Name, Url, DefaultBranch, CredentialName, Provider, Description, CreatedAt)
            VALUES (@Id, @Name, @Url, @DefaultBranch, @CredentialName, @Provider, @Description, @CreatedAt)
            """, repo);
    }

    public async Task UpdateAsync(Repo repo)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            UPDATE Repos SET Name = @Name, Url = @Url, DefaultBranch = @DefaultBranch,
                CredentialName = @CredentialName, Provider = @Provider, Description = @Description
            WHERE Id = @Id
            """, repo);
    }

    public async Task DeleteAsync(string id)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("DELETE FROM ProjectRepos WHERE RepoId = @Id; DELETE FROM Repos WHERE Id = @Id",
            new { Id = id });
    }

    // --- Project repo sets ---

    public async Task<List<Repo>> GetForProjectAsync(string projectId)
    {
        using var conn = _factory.CreateConnection();
        var repos = await conn.QueryAsync<Repo>("""
            SELECT r.* FROM Repos r
            JOIN ProjectRepos pr ON pr.RepoId = r.Id
            WHERE pr.ProjectId = @ProjectId
            ORDER BY r.Name
            """, new { ProjectId = projectId });
        return repos.ToList();
    }

    public async Task<Dictionary<string, List<string>>> GetRepoIdsByProjectAsync()
    {
        using var conn = _factory.CreateConnection();
        var rows = await conn.QueryAsync<(string ProjectId, string RepoId)>(
            "SELECT ProjectId, RepoId FROM ProjectRepos");
        return rows.GroupBy(r => r.ProjectId)
            .ToDictionary(g => g.Key, g => g.Select(r => r.RepoId).ToList());
    }

    public async Task SetProjectReposAsync(string projectId, IEnumerable<string> repoIds)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("DELETE FROM ProjectRepos WHERE ProjectId = @ProjectId",
            new { ProjectId = projectId });
        foreach (var repoId in repoIds.Distinct())
            await conn.ExecuteAsync(
                "INSERT INTO ProjectRepos (ProjectId, RepoId) VALUES (@ProjectId, @RepoId)",
                new { ProjectId = projectId, RepoId = repoId });
    }

    public async Task<int> CountProjectLinksAsync(string repoId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.ExecuteScalarAsync<int>(
            "SELECT COUNT(*) FROM ProjectRepos WHERE RepoId = @RepoId", new { RepoId = repoId });
    }
}
