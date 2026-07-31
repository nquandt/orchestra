namespace Orchestra.Domain.Models;

/// <summary>
/// Whether the local-only header authentication seam may switch on.
///
/// <para>The decision lives here, in a project with no framework dependencies, for one reason: this is
/// the only thing standing between a header-trusting authentication handler and a production
/// credential bypass, and it must be testable without dragging the whole web application into the test
/// project. The handler in <c>Orchestra.Api</c> reads its environment and configuration and then
/// delegates the actual rule to this method — so there is exactly one place to audit, and a test can
/// reach it.</para>
/// </summary>
public static class LocalDevAuthGate
{
    /// <summary>Configuration key that must be explicitly true. Never set in any deployed environment.</summary>
    public const string ConfigurationKey = "Orchestra:LocalDev:AuthEnabled";

    /// <summary>
    /// Both conditions are required, and they are independent: a deployed environment runs
    /// <c>Production</c> and so cannot opt in by configuration alone, while a developer's machine does
    /// not switch it on merely by being a developer's machine.
    /// </summary>
    /// <param name="environmentName">The host environment name, e.g. <c>Development</c>.</param>
    /// <param name="explicitlyEnabled">The value of <see cref="ConfigurationKey"/>.</param>
    public static bool ShouldEnable(string? environmentName, bool explicitlyEnabled) =>
        explicitlyEnabled
        && string.Equals(environmentName, "Development", StringComparison.Ordinal);
}
