using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Projects. Every method takes an <see cref="AccessScope"/> first — see <see cref="JobRepository"/>
/// for why enforcement lives here rather than in the endpoints.
/// </summary>
public class ProjectRepository
{
    private readonly IDbConnectionFactory _factory;

    public ProjectRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<Project?> GetByIdAsync(AccessScope scope, string id)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Project>(
            $"SELECT p.* FROM Projects p {ScopeSql.WhereProjectRead(scope, "p")} AND p.Id = @Id",
            ScopeSql.Params(scope, new { Id = id }));
    }

    /// <summary>
    /// Tenant-scoped fetch that skips the row-level readability rules — the 404-vs-403 discriminator.
    /// See <c>JobRepository.GetByIdUncheckedAsync</c>; the same caution applies, and the row must never
    /// be returned to a caller on the strength of this call alone.
    /// </summary>
    public async Task<Project?> GetByIdUncheckedAsync(AccessScope scope, string id)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Project>(
            $"SELECT * FROM Projects {ScopeSql.Where()} AND Id = @Id",
            ScopeSql.Params(scope, new { Id = id }));
    }

    public async Task<IEnumerable<Project>> ListAsync(AccessScope scope)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryAsync<Project>(
            $"SELECT p.* FROM Projects p {ScopeSql.WhereProjectRead(scope, "p")} ORDER BY p.CreatedAt DESC",
            ScopeSql.Params(scope));
    }

    public async Task<Project?> GetByRepoUrlAsync(AccessScope scope, string repoUrl)
    {
        var normalized = NormalizeRepoUrl(repoUrl);
        var matches = await ListAsync(scope);
        return matches.FirstOrDefault(p => NormalizeRepoUrl(p.RepoUrl) == normalized);
    }

    private static string NormalizeRepoUrl(string url) =>
        url.Trim().TrimEnd('/').ToLowerInvariant();

    public async Task CreateAsync(AccessScope scope, Project project)
    {
        (project.TenantId, project.TeamId) = ScopeSql.StampFor(scope, project.TeamId);

        using var conn = _factory.CreateConnection();
        // The creating principal is recorded so a private project stays readable by its author even if
        // they are not in the owning team.
        project.CreatedByPrincipalId ??= scope.PrincipalId;

        await conn.ExecuteAsync("""
            INSERT INTO Projects (Id, TenantId, TeamId, Name, RepoUrl, Branch, DefaultModel, DefaultMode,
                Visibility, CreatedByPrincipalId, CreatedAt)
            VALUES (@Id, @TenantId, @TeamId, @Name, @RepoUrl, @Branch, @DefaultModel, @DefaultMode,
                @Visibility, @CreatedByPrincipalId, @CreatedAt)
            """, project);
    }

    public async Task UpdateAsync(AccessScope scope, Project project)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync($"""
            UPDATE Projects SET Name = @Name, RepoUrl = @RepoUrl, Branch = @Branch,
                DefaultModel = @DefaultModel, DefaultMode = @DefaultMode
            {ScopeSql.Where()} AND Id = @Id
            """, ScopeSql.Params(scope, project));
    }

    public async Task UpdateBranchAsync(AccessScope scope, string id, string branch)
    {
        using var conn = _factory.CreateConnection();
        await conn.ExecuteAsync(
            $"UPDATE Projects SET Branch = @Branch {ScopeSql.Where()} AND Id = @Id",
            ScopeSql.Params(scope, new { Id = id, Branch = branch }));
    }
}
