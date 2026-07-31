using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Emits the tenant predicate for scoped queries, and builds the parameter set carrying it.
///
/// Every predicate this produces <b>leads with TenantId</b>, matching the leading column of every
/// composite index on a tenant-owned table (001_baseline.sql). That is not stylistic: a predicate
/// that filters on TenantId second still returns correct rows but scans, and the whole point of
/// denormalizing TenantId onto every table was to make the scoped read the fast read.
/// </summary>
public static class ScopeSql
{
    /// <summary>Parameter name used for the tenant predicate. Never collides with an entity column name.</summary>
    public const string TenantParam = "ScopeTenantId";

    /// <summary>
    /// The tenant predicate, optionally qualified by a table alias for joins.
    /// Returned bare (no <c>WHERE</c>/<c>AND</c>) so callers compose it explicitly.
    /// </summary>
    public static string Tenant(string? alias = null)
    {
        var prefix = string.IsNullOrEmpty(alias) ? "" : alias + ".";
        return $"{prefix}{nameof(AccessScope.TenantId)} = @{TenantParam}";
    }

    /// <summary>The tenant predicate as a complete leading WHERE clause.</summary>
    public static string Where(string? alias = null) => "WHERE " + Tenant(alias);

    /// <summary>
    /// Parameters for a scoped query: the tenant, plus whatever the caller supplies.
    /// </summary>
    public static DynamicParameters Params(AccessScope scope, object? extra = null)
    {
        ArgumentNullException.ThrowIfNull(scope);

        var p = extra is null ? new DynamicParameters() : new DynamicParameters(extra);
        p.Add(TenantParam, scope.TenantId);
        return p;
    }

    /// <summary>
    /// Stamps tenancy onto an entity about to be written. The tenant always comes from the scope —
    /// never from the entity — so a caller cannot write into a tenant it is not scoped to even by
    /// setting the field. The team is the entity's own when set (inherited from a parent), otherwise
    /// the scope's write team.
    /// </summary>
    public static (string TenantId, string TeamId) StampFor(AccessScope scope, string? entityTeamId)
    {
        ArgumentNullException.ThrowIfNull(scope);
        return (scope.TenantId, scope.ResolveWriteTeamId(entityTeamId));
    }
}
