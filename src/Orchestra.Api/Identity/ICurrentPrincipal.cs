using Orchestra.Domain.Models;

namespace Orchestra.Api.Identity;

/// <summary>
/// Resolves the current authenticated principal, tenant, and user, cached for the request lifetime.
/// Returns null if the request is unauthenticated, has no usable subject, or identity resolution fails.
/// </summary>
public interface ICurrentPrincipal
{
    /// <summary>
    /// Gets the current principal and tenant, or null if resolution failed or the request is unauthenticated.
    /// Cached per scope for the request lifetime — multiple calls within a request return the same object.
    /// </summary>
    Task<CurrentPrincipalInfo?> GetAsync(CancellationToken ct);
}

/// <summary>
/// The resolved caller: tenant, principal, and user. All three are guaranteed non-null when returned by ICurrentPrincipal.GetAsync.
/// </summary>
public sealed record CurrentPrincipalInfo(Tenant Tenant, Principal Principal, User User);
