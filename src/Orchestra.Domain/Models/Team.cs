namespace Orchestra.Domain.Models;

/// <summary>
/// A team: the unit projects and jobs are owned by, and the unit team-visible rows are shared through.
///
/// <para>A team is tenant-owned but is not itself <see cref="ITenantOwned"/>: that interface exists so
/// tenancy can be <i>stamped</i> onto a row from a scope, and a team's "owning team" is itself, which
/// would make <see cref="AccessScope.Of"/> circular rather than meaningful.</para>
/// </summary>
public class Team
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string? TenantId { get; set; }
    public string Name { get; set; } = string.Empty;

    /// <summary>Unique per tenant, never globally — see access-control.md "Teams and projects".</summary>
    public string Slug { get; set; } = string.Empty;

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

/// <summary>A principal's membership of a team, carrying the role that gates team administration.</summary>
public class TeamMember
{
    public string TeamId { get; set; } = string.Empty;
    public string PrincipalId { get; set; } = string.Empty;
    public string? TenantId { get; set; }
    public string Role { get; set; } = TeamRoles.Member;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

/// <summary>
/// Team roles. <c>owner</c> and <c>admin</c> may manage membership and create projects;
/// <c>member</c> may create work inside the team's projects.
/// </summary>
public static class TeamRoles
{
    public const string Owner = "owner";
    public const string Admin = "admin";
    public const string Member = "member";

    public static readonly string[] All = [Owner, Admin, Member];

    public static bool IsValid(string? role) =>
        role is not null && All.Contains(role, StringComparer.OrdinalIgnoreCase);

    public static string? Normalize(string? role) =>
        All.FirstOrDefault(r => string.Equals(r, role, StringComparison.OrdinalIgnoreCase));

    /// <summary>Roles that may manage the team's membership and its projects (permission rules table).</summary>
    public static bool CanAdminister(string? role) =>
        string.Equals(role, Owner, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(role, Admin, StringComparison.OrdinalIgnoreCase);
}
