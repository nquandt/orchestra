using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

public class ProjectRepository
{
    private readonly IDbConnectionFactory _factory;

    public ProjectRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<Project?> GetByIdAsync(string id)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Project>(
            "SELECT * FROM Projects WHERE Id = @Id", new { Id = id });
    }

    public async Task<IEnumerable<Project>> ListAsync()
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<Project>(
            "SELECT * FROM Projects ORDER BY CreatedAt DESC");
    }

    public async Task<Project?> GetByRepoUrlAsync(string repoUrl)
    {
        var normalized = NormalizeRepoUrl(repoUrl);
        using var conn = _factory.CreateConnection();
        var matches = await conn.QueryAsync<Project>(
            "SELECT * FROM Projects ORDER BY CreatedAt DESC");
        return matches.FirstOrDefault(p => NormalizeRepoUrl(p.RepoUrl) == normalized);
    }

    private static string NormalizeRepoUrl(string url) =>
        url.Trim().TrimEnd('/').ToLowerInvariant();

    public async Task CreateAsync(Project project)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            INSERT INTO Projects (Id, Name, RepoUrl, Branch, DefaultModel, DefaultMode, CreatedAt)
            VALUES (@Id, @Name, @RepoUrl, @Branch, @DefaultModel, @DefaultMode, @CreatedAt)
            """, project);
    }

    public async Task UpdateAsync(Project project)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync("""
            UPDATE Projects SET Name = @Name, RepoUrl = @RepoUrl, Branch = @Branch,
                DefaultModel = @DefaultModel, DefaultMode = @DefaultMode
            WHERE Id = @Id
            """, project);
    }

    public async Task UpdateBranchAsync(string id, string branch)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync(
            "UPDATE Projects SET Branch = @Branch WHERE Id = @Id",
            new { Id = id, Branch = branch });
    }
}
