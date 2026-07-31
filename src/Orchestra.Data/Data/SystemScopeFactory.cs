using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Builds <see cref="AccessScope"/>s for platform machinery that has no HttpContext — the Processor,
/// the scheduler, reconcilers, and the PR event pipeline.
///
/// <para><b>Why this exists.</b> Those components are handed an id (a job id off a Service Bus message,
/// a task id from a scheduler wake-up) and must load the entity. But loading the entity requires a
/// scope, and building the scope requires knowing the tenant — which is on the entity. Something has
/// to break the cycle.</para>
///
/// <para><b>How it breaks it.</b> With exactly one narrow, auditable lookup per entity type that
/// returns <i>only tenancy columns</i>, never entity data. This mirrors
/// <c>PrincipalRepository.FindTenantIdBySubjectAsync</c>, the other place where an id must be resolved
/// to a tenant before a tenant is known. Discovering which tenant owns an id you were already given is
/// not a cross-tenant read; returning that id's row would be.</para>
///
/// <para><b>The alternative, and why not yet.</b> The structurally cleaner answer is for every Service
/// Bus message to carry its tenant, making this class unnecessary. That is a message-contract change
/// across the worker, the API, and the Processor, and it wants to happen alongside the per-tenant
/// message routing that phase 7 needs anyway. Until then this is the seam — and because it is one
/// class, phase 7 replaces it rather than hunting call sites.</para>
/// </summary>
public interface ISystemScopeFactory
{
    /// <summary>The system scope owning a job, or null when no such job exists.</summary>
    Task<AccessScope?> ForJobAsync(string jobId);

    /// <summary>The system scope owning a task, or null when no such task exists.</summary>
    Task<AccessScope?> ForTaskAsync(string taskId);

    /// <summary>The system scope owning a project, or null when no such project exists.</summary>
    Task<AccessScope?> ForProjectAsync(string projectId);

    /// <summary>A system scope for a tenant already known — no lookup needed.</summary>
    AccessScope ForTenant(string tenantId) => AccessScope.System(tenantId);
}

public sealed class SystemScopeFactory : ISystemScopeFactory
{
    private readonly IDbConnectionFactory _factory;

    public SystemScopeFactory(IDbConnectionFactory factory) => _factory = factory;

    public Task<AccessScope?> ForJobAsync(string jobId) => ResolveAsync("Jobs", jobId);

    public Task<AccessScope?> ForTaskAsync(string taskId) => ResolveAsync("Tasks", taskId);

    public Task<AccessScope?> ForProjectAsync(string projectId) => ResolveAsync("Projects", projectId);

    /// <summary>
    /// The one unscoped query in this class, and the reason the table name is a constant supplied by
    /// this class rather than a parameter: it is interpolated into SQL, so it must never be reachable
    /// from caller input.
    /// </summary>
    private async Task<AccessScope?> ResolveAsync(string table, string id)
    {
        if (string.IsNullOrWhiteSpace(id)) return null;

        using var conn = _factory.CreateConnection();
        var row = await conn.QueryFirstOrDefaultAsync<TenancyRow>(
            $"SELECT TenantId, TeamId FROM {table} WHERE Id = @Id", new { Id = id });

        return row is null ? null : AccessScope.SystemForTeam(row.TenantId, row.TeamId);
    }

    private sealed class TenancyRow
    {
        public string TenantId { get; set; } = string.Empty;
        public string TeamId { get; set; } = string.Empty;
    }
}
