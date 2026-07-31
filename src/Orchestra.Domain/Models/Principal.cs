namespace Orchestra.Domain.Models;

/// <summary>
/// Principal: a unified table for humans and agents. All membership, grant, and share records key on PrincipalId
/// so an agent can be granted exactly what a user can through identical code.
/// Kind is one of: user | agent | system.
/// </summary>
public class Principal
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string TenantId { get; set; } = string.Empty;
    /// <summary>Kind: "user", "agent", or "system".</summary>
    public string Kind { get; set; } = string.Empty;
    /// <summary>Display name shown in logs, audit events, and the UI.</summary>
    public string DisplayName { get; set; } = string.Empty;
    /// <summary>Enabled = 0 is a hard deny at scope construction, before any query runs. Covers offboarded employees and misbehaving agents.</summary>
    public bool Enabled { get; set; } = true;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
