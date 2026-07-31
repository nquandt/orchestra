using System.Security.Claims;

namespace Orchestra.Api.Identity;

/// <summary>
/// The identity-provider resolution seam: the only place in the codebase permitted to interpret
/// provider-specific claim names (spec requirement 2).
///
/// Returns <see cref="ResolvedIdentity"/> when the token carries a usable subject claim, null
/// otherwise. Future implementations (e.g., WorkOS for the shared host in phase 7) drop in
/// beside <see cref="EntraTenantIdentityResolver"/> without altering any other component.
/// </summary>
public interface ITenantIdentityResolver
{
    /// <summary>
    /// Resolve a JWT's claims into tenant, subject, email, and display name.
    /// </summary>
    /// <param name="claims">The ClaimsPrincipal from the authenticated token.</param>
    /// <param name="ct">Cancellation token.</param>
    /// <returns>
    /// A <see cref="ResolvedIdentity"/> when the token carries a usable subject claim;
    /// null when no subject is present.
    /// </returns>
    Task<ResolvedIdentity?> ResolveAsync(ClaimsPrincipal claims, CancellationToken ct);
}
