namespace Orchestra.Domain.Models;

/// <summary>
/// A share of one session's transcript with one principal.
///
/// <para><b>A share conveys transcript access, never project access</b> (access-control.md, AQ-02).
/// That asymmetry is the whole design: a <see cref="ShareRoles.Viewer"/> share is narrow and safe,
/// but a <see cref="ShareRoles.Collaborator"/> steers an agent that acts on the project with its own
/// authority — so a collaborator must <i>already</i> hold project read, checked both when the share is
/// granted and every time it is used, because project access can be revoked afterwards.</para>
/// </summary>
public class SessionShare
{
    /// <summary>The session — a <c>Jobs</c> row with <c>SessionKind='remote'</c>. There is no sessions table.</summary>
    public string JobId { get; set; } = string.Empty;

    public string PrincipalId { get; set; } = string.Empty;
    public string? TenantId { get; set; }
    public string Role { get; set; } = ShareRoles.Viewer;
    public string? GrantedByPrincipalId { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

/// <summary>
/// Share roles. Kept as two named roles rather than a boolean precisely because the difference —
/// watching a transcript versus injecting a turn into someone else's agent — is a real authority
/// boundary, not a flag.
/// </summary>
public static class ShareRoles
{
    /// <summary>Reads and streams the transcript. Never injects a turn.</summary>
    public const string Viewer = "viewer";

    /// <summary>Steers the session. Requires current project read at use time, not just at grant time.</summary>
    public const string Collaborator = "collaborator";

    public static readonly string[] All = [Viewer, Collaborator];

    public static bool IsValid(string? role) =>
        role is not null && All.Contains(role, StringComparer.OrdinalIgnoreCase);

    public static string? Normalize(string? role) =>
        All.FirstOrDefault(r => string.Equals(r, role, StringComparison.OrdinalIgnoreCase));

    public static bool IsCollaborator(string? role) =>
        string.Equals(role, Collaborator, StringComparison.OrdinalIgnoreCase);
}
