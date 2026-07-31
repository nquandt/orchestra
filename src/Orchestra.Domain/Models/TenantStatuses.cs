namespace Orchestra.Domain.Models;

/// <summary>Tenant status values stored as lowercase strings in SQL (never enum ordinals).</summary>
public static class TenantStatuses
{
    public const string Active = "active";
    public const string Suspended = "suspended";
}
