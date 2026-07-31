using System.Security.Claims;
using Microsoft.Extensions.Logging;

namespace Orchestra.Api.Identity;

/// <summary>
/// Resolves Entra ID (Azure AD) JWT claims into tenant, subject, email, and display name.
///
/// Claim reading, in priority order:
/// - Tenant: <c>http://schemas.microsoft.com/identity/claims/tenantid</c>, falling back to <c>tid</c>.
/// - Subject: <c>http://schemas.microsoft.com/identity/claims/objectidentifier</c>, falling back to
///   <c>oid</c>, then <c>sub</c>. (<c>oid</c> is stable per-user-per-tenant; <c>sub</c> is only
///   pairwise-stable per application, so it is the last resort.)
/// - Email: <c>preferred_username</c>, then <c>email</c>, then <see cref="ClaimTypes.Email"/>, then <c>upn</c>.
/// - DisplayName: <c>name</c>, then <see cref="ClaimTypes.Name"/>.
///
/// Returns null if no subject claim is present. Does not log claim values (PII); logs only whether
/// resolution succeeded.
/// </summary>
public sealed class EntraTenantIdentityResolver : ITenantIdentityResolver
{
    private readonly ILogger<EntraTenantIdentityResolver> _logger;

    public EntraTenantIdentityResolver(ILogger<EntraTenantIdentityResolver> logger) => _logger = logger;

    public Task<ResolvedIdentity?> ResolveAsync(ClaimsPrincipal claims, CancellationToken ct)
    {
        // No async work needed, but interface requires Task
        var subject = GetFirstClaimValue(claims,
            "http://schemas.microsoft.com/identity/claims/objectidentifier",
            "oid",
            "sub");

        if (string.IsNullOrWhiteSpace(subject))
        {
            _logger.LogDebug("Entra identity resolution: no subject claim found");
            return Task.FromResult<ResolvedIdentity?>(null);
        }

        var idpTenantId = GetFirstClaimValue(claims,
            "http://schemas.microsoft.com/identity/claims/tenantid",
            "tid");

        var email = GetFirstClaimValue(claims,
            "preferred_username",
            "email",
            ClaimTypes.Email,
            "upn");

        var displayName = GetFirstClaimValue(claims,
            "name",
            ClaimTypes.Name);

        _logger.LogDebug("Entra identity resolution: succeeded");

        return Task.FromResult<ResolvedIdentity?>(
            new ResolvedIdentity(
                IdpTenantId: idpTenantId,
                Subject: subject,
                Email: email,
                DisplayName: displayName));
    }

    /// <summary>
    /// Returns the first non-empty claim value from a list of claim type names, or null.
    /// </summary>
    private static string? GetFirstClaimValue(ClaimsPrincipal claims, params string[] claimTypeNames)
    {
        foreach (var claimType in claimTypeNames)
        {
            var value = claims.FindFirst(claimType)?.Value;
            if (!string.IsNullOrWhiteSpace(value))
                return value;
        }
        return null;
    }
}
