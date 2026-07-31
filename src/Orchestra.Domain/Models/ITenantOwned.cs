namespace Orchestra.Domain.Models;

/// <summary>
/// An entity that belongs to a tenant and a team. Implemented by every row type the access-control
/// model covers, so tenancy can be read and stamped uniformly.
/// </summary>
public interface ITenantOwned
{
    /// <summary>Owning tenant. Stamped from the writing <see cref="AccessScope"/>; never trusted from a caller.</summary>
    string? TenantId { get; set; }

    /// <summary>Owning team.</summary>
    string? TeamId { get; set; }
}
