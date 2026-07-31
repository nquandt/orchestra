namespace Orchestra.Api.Identity;

/// <summary>
/// Deployment tenancy configuration, bound from <c>Orchestra:Tenancy</c>.
///
/// <list type="bullet">
/// <item><see cref="Mode"/>: <c>shared</c> (many tenants per deployment) or <c>dedicated</c> (pinned to one tenant).</item>
/// <item><see cref="TenantId"/>: Required when <see cref="Mode"/> is <c>dedicated</c>; the Orchestra tenant ID to pin to.</item>
/// </list>
/// </summary>
public sealed class TenancyOptions
{
    /// <summary>
    /// Deployment mode: "shared" (many tenants) or "dedicated" (one pinned tenant).
    /// Defaults to "shared".
    /// </summary>
    public string Mode { get; init; } = "shared";

    /// <summary>
    /// The Orchestra tenant ID to pin to. Required when <see cref="Mode"/> is "dedicated".
    /// </summary>
    public string? TenantId { get; init; }

    /// <summary>
    /// Convenience property: true when <see cref="Mode"/> is "dedicated".
    /// </summary>
    public bool IsDedicated => string.Equals(Mode, "dedicated", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Validates that the configuration is well-formed:
    /// - <see cref="Mode"/> must be "shared" or "dedicated" (case-insensitive).
    /// - When <see cref="Mode"/> is "dedicated", <see cref="TenantId"/> must be non-empty.
    ///
    /// Throws <see cref="InvalidOperationException"/> with a clear message if validation fails.
    /// </summary>
    public void Validate()
    {
        var modeNormalized = Mode?.Trim() ?? "";

        if (!string.Equals(modeNormalized, "shared", StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(modeNormalized, "dedicated", StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException(
                $"Orchestra:Tenancy:Mode must be 'shared' or 'dedicated', not '{modeNormalized}'.");
        }

        if (string.Equals(modeNormalized, "dedicated", StringComparison.OrdinalIgnoreCase))
        {
            if (string.IsNullOrWhiteSpace(TenantId))
            {
                throw new InvalidOperationException(
                    "Orchestra:Tenancy:TenantId is required when Orchestra:Tenancy:Mode is 'dedicated'.");
            }
        }
    }
}
