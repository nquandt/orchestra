namespace Orchestra.Domain.Models;

/// <summary>Principal kind values stored as lowercase strings in SQL (never enum ordinals).</summary>
public static class PrincipalKinds
{
    public const string User = "user";
    public const string Agent = "agent";
    public const string System = "system";
}
