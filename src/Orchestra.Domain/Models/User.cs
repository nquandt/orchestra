namespace Orchestra.Domain.Models;

/// <summary>
/// User: just-in-time provisioned on first authenticated request. Linked to a Principal.
/// IdpSubject is the subject claim from the identity provider (e.g., Entra oid).
/// Per the spec, IdpSubject uniqueness is scoped to the tenant — same subject in different tenants is permitted.
/// </summary>
public class User
{
    public string PrincipalId { get; set; } = string.Empty;
    public string TenantId { get; set; } = string.Empty;
    /// <summary>Identity provider subject (e.g., Entra oid). Unique per tenant, not globally.</summary>
    public string IdpSubject { get; set; } = string.Empty;
    /// <summary>Null when the identity provider returns no email claim.</summary>
    public string? Email { get; set; }
    /// <summary>Refreshed on every authenticated request; used to track user activity.</summary>
    public DateTime? LastSeenAt { get; set; }
}
