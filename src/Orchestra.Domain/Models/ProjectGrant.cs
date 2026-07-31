namespace Orchestra.Domain.Models;

/// <summary>
/// An explicit grant of one project to one principal, independent of team membership.
/// This is how someone outside the owning team reads or contributes to a project.
/// </summary>
public class ProjectGrant
{
    public string ProjectId { get; set; } = string.Empty;
    public string PrincipalId { get; set; } = string.Empty;
    public string? TenantId { get; set; }
    public string Role { get; set; } = GrantRoles.Viewer;
    public string? GrantedByPrincipalId { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

// GrantRoles itself lives in AgentIdentity.cs — project grants and agent grants share one role
// vocabulary deliberately (ADR-16 decision 3), so that an agent flows through identical authorization
// code rather than a parallel machine-actor path. Phase 6 extends it there rather than forking it.
