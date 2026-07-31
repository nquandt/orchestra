namespace Orchestra.Domain.Models;

/// <summary>Tenancy mode values stored as lowercase strings in SQL (never enum ordinals).</summary>
public static class TenancyModes
{
    public const string Shared = "shared";
    public const string Dedicated = "dedicated";
}
