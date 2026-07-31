namespace Orchestra.Api.Identity;

/// <summary>
/// The output of identity-provider claim resolution: tenant, subject, email, and display name.
///
/// <see cref="IdpTenantId"/> is the provider's own organization/tenant claim (nullable when the provider
/// has no opinion about which Orchestra tenant this subject belongs to). <see cref="Subject"/> is the
/// stable, provider-scoped subject identifier that must never be null when a <see cref="ResolvedIdentity"/>
/// is returned (returning null instead signals "no usable subject" to the caller).
/// </summary>
public sealed record ResolvedIdentity(
    string? IdpTenantId,   // provider org/tenant claim, null when the provider has no opinion
    string Subject,        // stable subject id — 'oid' for Entra
    string? Email,
    string? DisplayName);
