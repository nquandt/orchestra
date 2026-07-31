using System.Text.Json;

namespace Orchestra.Domain.Models;

/// <summary>
/// A persistent agent principal with capabilities, grants, and spend limits
/// (spec/openspecs/access-control.md — "Agent identities — declarative").
///
/// Identities are normally declared in a repo and reconciled, so widening an agent's authority
/// is a reviewable pull request rather than database state nobody remembers changing.
/// </summary>
public class AgentIdentity
{
    /// <summary>Primary key — also the Principals row this identity is the agent side of.</summary>
    public string PrincipalId { get; set; } = string.Empty;
    public string TenantId { get; set; } = string.Empty;
    /// <summary>Stable name from the declaration's <c>id</c> field. Unique per tenant.</summary>
    public string Slug { get; set; } = string.Empty;
    /// <summary>NULL means tenant-owned: an agent spanning every project without belonging to any team.</summary>
    public string? OwnerTeamId { get; set; }
    /// <summary>declared | managed.</summary>
    public string Source { get; set; } = AgentIdentitySources.Declared;
    /// <summary>File path + commit for declared identities — the provenance of the current capability set.</summary>
    public string? SourceRef { get; set; }
    /// <summary>JSON array of capability names. Null/empty means no capabilities: default deny.</summary>
    public string? CapabilitiesJson { get; set; }
    /// <summary>
    /// Disabling is how a declaration disappearing from the repo is handled — never deletion,
    /// because the identity's audit trail and job history must survive.
    /// </summary>
    public bool Enabled { get; set; } = true;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    /// <summary>Deserialises <see cref="CapabilitiesJson"/>. A malformed or absent value yields the empty set (default deny).</summary>
    public IReadOnlySet<string> GetCapabilities()
    {
        if (string.IsNullOrWhiteSpace(CapabilitiesJson))
            return new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            var list = JsonSerializer.Deserialize<List<string>>(CapabilitiesJson);
            return Capabilities.Normalize(list).Known;
        }
        catch (JsonException)
        {
            // A corrupt capability blob must fail closed, not open.
            return new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        }
    }

    public void SetCapabilities(IEnumerable<string> capabilities) =>
        CapabilitiesJson = JsonSerializer.Serialize(
            Capabilities.Normalize(capabilities).Known.OrderBy(c => c, StringComparer.Ordinal).ToList());
}

public static class AgentIdentitySources
{
    /// <summary>Reconciled from <c>.orchestra/agents/*.md</c> frontmatter.</summary>
    public const string Declared = "declared";
    /// <summary>Created through the API — the escape hatch for anything not repo-backed.</summary>
    public const string Managed = "managed";
}

/// <summary>Row-level access for an agent at tenant, team, or project scope.</summary>
public class AgentGrant
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string TenantId { get; set; } = string.Empty;
    public string AgentPrincipalId { get; set; } = string.Empty;
    /// <summary>tenant | team | project.</summary>
    public string ScopeType { get; set; } = string.Empty;
    /// <summary>NULL for tenant scope.</summary>
    public string? ScopeId { get; set; }
    /// <summary>admin | member | viewer.</summary>
    public string Role { get; set; } = string.Empty;
    public string? GrantedByPrincipalId { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

public static class GrantScopeTypes
{
    public const string Tenant = "tenant";
    public const string Team = "team";
    public const string Project = "project";

    public static bool IsValid(string? scopeType) =>
        scopeType is Tenant or Team or Project;
}

public static class GrantRoles
{
    public const string Admin = "admin";
    public const string Member = "member";
    public const string Viewer = "viewer";

    public static readonly string[] All = [Admin, Member, Viewer];

    public static bool IsValid(string? role) =>
        role is Admin or Member or Viewer;

    public static string? Normalize(string? role) =>
        All.FirstOrDefault(r => string.Equals(r, role, StringComparison.OrdinalIgnoreCase));

    /// <summary>Grants that permit creating work in the project, as opposed to only reading it.</summary>
    public static bool CanWrite(string? role) =>
        string.Equals(role, Admin, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(role, Member, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// v1 restricts tenant-scope grants to <c>viewer</c>. A write-capable agent with automatic reach
    /// into every project — including projects that do not exist yet — is the single largest blast
    /// radius the system can produce, and it is created by one row. Agents needing broad write
    /// enumerate team-scope grants instead: more rows, but each is a decision about a specific team.
    /// Enforced here rather than as a CHECK constraint, which would not survive the portability
    /// requirement in spec/openspecs/datastore-service.md cleanly.
    /// </summary>
    public static bool IsAllowedForScope(string scopeType, string role) =>
        !string.Equals(scopeType, GrantScopeTypes.Tenant, StringComparison.OrdinalIgnoreCase)
        || string.Equals(role, Viewer, StringComparison.OrdinalIgnoreCase);
}

/// <summary>Budget and rate limits for a principal, team, or tenant.</summary>
public class SpendLimit
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string TenantId { get; set; } = string.Empty;
    /// <summary>principal | team | tenant.</summary>
    public string SubjectType { get; set; } = string.Empty;
    /// <summary>NULL when SubjectType = tenant.</summary>
    public string? SubjectId { get; set; }
    public int PeriodDays { get; set; } = 30;
    public decimal? LimitUsd { get; set; }
    public int? MaxJobsPerDay { get; set; }
    public int? MaxConcurrentJobs { get; set; }
    /// <summary>
    /// Dollars and throughput are different controls on different timescales: a tenant can be well
    /// within budget and still saturate the shared Foundry deployment's TPM quota right now.
    /// </summary>
    public long? MaxTokensPerMinute { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

public static class SpendSubjectTypes
{
    public const string Principal = "principal";
    public const string Team = "team";
    public const string Tenant = "tenant";
}
